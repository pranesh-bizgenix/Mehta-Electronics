// Documentation-only route discovery. No application request handler is invoked.
import fs from 'node:fs';
import path from 'node:path';
import {registerHooks} from 'node:module';
import {parse} from 'acorn';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const sources = new Map();
function walk(dir) {
  for (const e of fs.readdirSync(dir, {withFileTypes:true})) {
    const p=path.join(dir,e.name);
    if(e.isDirectory()) walk(p);
    else if(e.name.endsWith('.js')) {
      const text=fs.readFileSync(p,'utf8');
      sources.set(p,{file:path.relative(root,p).replaceAll('\\','/'),text,ast:parse(text,{ecmaVersion:'latest',sourceType:'module',locations:true})});
    }
  }
}
walk(path.join(root,'src'));

export function visit(node, fn) {
  if(!node||typeof node!=='object'||typeof node.type!=='string')return;
  fn(node);
  for(const value of Object.values(node)) {
    if(Array.isArray(value))for(const child of value)visit(child,fn);
    else if(value&&typeof value==='object'&&typeof value.type==='string')visit(value,fn);
  }
}
let layeredLocations;
export function location(handler, stack='', definition=null) {
  if(definition){
    if(!layeredLocations){
      layeredLocations=new Map();
      for(const source of sources.values())visit(source.ast,node=>{
        if(node.type!=='ObjectExpression')return;
        const properties=new Map(node.properties.filter(p=>p.type==='Property'&&!p.computed).map(p=>[p.key.name??p.key.value,p.value]));
        const method=properties.get('method'),pattern=properties.get('path');
        if(method?.type!=='Literal'||pattern?.type!=='Literal'||typeof pattern.value!=='string')return;
        const key=method.value+' '+pattern.value;
        const entries=layeredLocations.get(key)??[];entries.push({file:source.file,line:node.loc.start.line});layeredLocations.set(key,entries);
      });
    }
    const entries=layeredLocations.get(definition.method+' '+definition.path);
    if(entries?.length===1)return entries[0];
  }else{
    // Skip Error and the route constructor's own frame. Shared wrappers may
    // have identical source text across files, so their call site wins.
    for(const line of stack.split('\n').slice(2)){
      const m=line.match(/(file:\/\/\/[^\s)]+):(\d+):\d+/);
      if(m){const file=fileURLToPath(m[1]);if(sources.has(file)&&!file.endsWith(path.join('core','http.js')))return {file:sources.get(file).file,line:Number(m[2])};}
    }
  }
  const text=handler?.toString();
  if(text) for(const s of sources.values()) {
    const index=s.text.indexOf(text);
    if(index>=0) return {file:s.file,line:s.text.slice(0,index).split('\n').length};
  }
  for(const line of stack.split('\n')) {
    const m=line.match(/(file:\/\/\/[^\s)]+):(\d+):\d+/);
    if(m) {const p=fileURLToPath(m[1]);if(sources.has(p)&&!p.endsWith(path.join('core','http.js'))) return {file:sources.get(p).file,line:Number(m[2])};}
  }
  throw Error('Unlocated route handler; documentation discovery must fail visibly.');
}

/** Collect both flag states with explicit documentation-only configuration. */
async function captureInWorker() {
  const appUrl=pathToFileURL(path.join(root,'src/app.js')).href;
  const schemaUrl=pathToFileURL(path.join(root,'src/core/schema.js')).href;
  const httpUrl=pathToFileURL(path.join(root,'src/core/http.js')).href;
  const hook=registerHooks({load(url,context,next){
    const result=next(url,context);
    if(![appUrl,schemaUrl,httpUrl].includes(url)) return result;
    let source=String(result.source);
    if(url===schemaUrl) source+=`\nfor(const [kind,original] of Object.entries(s)) { s[kind]=function(...args) { const value=original.apply(this,args); value.__apiDocumentation={kind,args}; return value; }; }\n`;
    if(url===httpUrl) source=source.replace('legacy.mfaExempt =','legacy.__apiDefinition = def; legacy.mfaExempt =');
    if(url===appUrl) {
      const ast=parse(source,{ecmaVersion:'latest',sourceType:'module'});
      const app=ast.body.map(n=>n.declaration??n).find(n=>n.type==='FunctionDeclaration'&&n.id?.name==='createApp');
      const statement=app.body.body.find(n=>n.type==='VariableDeclaration'&&n.declarations.some(d=>d.id.name==='routes'));
      if(!statement) throw Error('Application route composition changed; update documentation discovery.');
      source=source.slice(0,statement.end)+'\n  return routes;\n'+source.slice(statement.end);
      const original='({ method, pattern, permission, handler })';
      if(!source.includes(original)) throw Error('Route constructor changed; documentation discovery needs review.');
      source=source.replace(original,'({ method, pattern, permission, handler, __apiStack: new Error().stack })');
    }
    return {...result,source};
  }});
  const originalFetch=globalThis.fetch;
  globalThis.fetch=()=>{throw Error('Network access is forbidden during API documentation generation.');};
  const db=new Proxy({}, {get(_target,key){if(key==='then')return undefined;throw Error('Database access is forbidden during API documentation generation: '+String(key));}});
  try {
    const {createApp}=await import(appUrl);
    const collect=enabled=>createApp({db,config:{emailAutomationEnabled:enabled,emailAutomationDataMode:'mock',mfaEnabled:true},connectorStore:{},outboundMailer:{send(){throw Error('Email sending is forbidden during documentation generation.');}}});
    const off=collect(false),on=collect(true),baseline=new Set(off.map(r=>r.method+' '+r.pattern));
    return on.map(r=>({...r,source:location(r.__apiDefinition?.handler??r.handler,r.__apiStack,r.__apiDefinition),featureFlag:baseline.has(r.method+' '+r.pattern)?null:'EMAIL_AUTOMATION_ENABLED'}));
  } finally {hook.deregister();globalThis.fetch=originalFetch;}
}

// Hooks and module caches belong only to the throwaway capture process. Tools
// importing the generator never receive an instrumented application module.
export async function discoverRoutes() {
  const raw=execFileSync(process.execPath,[fileURLToPath(import.meta.url),'--capture'],{cwd:root,encoding:'utf8',windowsHide:true,maxBuffer:32*1024*1024});
  const rows=JSON.parse(raw,(_key,v)=>v?.__apiRegex?new RegExp(v.source,v.flags):v);
  return rows.map(r=>({...r,handler:{toString:()=>r.handlerSource},...(r.__apiDefinition?{__apiDefinition:{...r.__apiDefinition,handler:{toString:()=>r.definitionHandlerSource}}}:{})}));
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)&&process.argv.includes('--capture')){
  const routes=await captureInWorker();
  const rows=routes.map(r=>({method:r.method,pattern:r.pattern,permission:r.permission,mfaExempt:r.mfaExempt,featureFlag:r.featureFlag,source:r.source,handlerSource:r.handler.toString(),...(r.__apiDefinition?{__apiDefinition:r.__apiDefinition,definitionHandlerSource:r.__apiDefinition.handler.toString()}:{})}));
  process.stdout.write(JSON.stringify(rows,(_key,v)=>v instanceof RegExp?{__apiRegex:true,source:v.source,flags:v.flags}:v));
}
