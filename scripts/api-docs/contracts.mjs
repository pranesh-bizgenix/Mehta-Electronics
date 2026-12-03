import path from 'node:path';
import {root,sources,visit} from './registry.mjs';

// Static schema expressions are represented as data, never evaluated as code.
export const schemaModel=Object.fromEntries(['string','text','reason','email','int','id','uuid','decimal','bool','enum','date','datetime','array','object','json'].map(kind=>[kind,(...args)=>({__apiDocumentation:{kind,args},isOptional:false,isNullable:false,optional(){return {...this,isOptional:true};},nullable(){return {...this,isNullable:true};},default(v){return {...this,isOptional:true,defaultValue:v};}})]));

export function schemaOf(schema) {
  const meta=schema?.__apiDocumentation;
  if(!meta) return {'x-contract-coverage':'unspecified'};
  const [a={},b={}] = meta.args;
  let out;
  switch(meta.kind) {
    case 'object': {
      const properties=Object.fromEntries(Object.entries(a).map(([k,v])=>[k,schemaOf(v)]));
      const required=Object.entries(a).filter(([,v])=>!v.isOptional).map(([k])=>k);
      out={type:'object',properties,additionalProperties:b.strict===false};
      if(required.length)out.required=required;
      break;
    }
    case 'array':out={type:'array',items:schemaOf(a),minItems:b.min??0,maxItems:b.max??500};break;
    case 'string':out={type:'string',minLength:a.min??0,maxLength:a.max??2000,...(a.pattern?{pattern:a.pattern.source}:{})};break;
    case 'text':out={type:'string',maxLength:a.max??20000};break;
    case 'reason':out={type:'string',minLength:3,maxLength:1000};break;
    case 'email':out={type:'string',format:'email',maxLength:254};break;
    case 'int':case 'id':out={type:'integer',minimum:meta.kind==='id'?1:a.min??Number.MIN_SAFE_INTEGER,maximum:a.max??Number.MAX_SAFE_INTEGER,'x-input-coercion':'Also accepts a valid whole-number string.'};break;
    case 'uuid':out={type:'string',format:'uuid'};break;
    case 'decimal':out={type:'string',pattern:(a.allowNegative?'^-?':'^')+'\\d{1,14}(?:\\.\\d{1,6})?$',description:'Exact decimal string; do not convert financial amounts to binary floating point.',...(a.min!==undefined?{'x-decimal-minimum':String(a.min)}:{}),...(a.max!==undefined?{'x-decimal-maximum':String(a.max)}:{})};break;
    case 'bool':out={type:'boolean','x-input-coercion':'Also accepts the strings true and false.'};break;
    case 'enum':out={type:typeof a[0]==='number'?'number':'string',enum:a};break;
    case 'date':out={type:'string',format:'date'};break;
    case 'datetime':out={type:'string',format:'date-time',maxLength:40};break;
    case 'json':out={description:'JSON value; service-level validation still applies.','x-max-serialized-bytes':a.maxBytes??20000};break;
    default:throw Error('Undocumented schema kind: '+meta.kind);
  }
  if(schema.isNullable)out.nullable=true;
  if(schema.defaultValue!==undefined&&typeof schema.defaultValue!=='function')out.default=schema.defaultValue;
  return out;
}

const contexts=new Map();
function context(file) {
  const source=sources.get(path.resolve(root,file));
  if(!source)throw Error('Unknown source '+file);
  if(contexts.has(file))return contexts.get(file);
  const vars=new Map(),imports=new Map(),instances=new Map(),classes=new Map();
  for(const node of source.ast.body) {
    const n=node.declaration??node;
    if(n.type==='VariableDeclaration')for(const d of n.declarations)if(d.id.type==='Identifier')vars.set(d.id.name,d.init);
    if(n.type==='FunctionDeclaration')vars.set(n.id.name,n);
    if(n.type==='ClassDeclaration')classes.set(n.id.name,n);
    if(n.type==='ImportDeclaration'&&n.source.value.startsWith('.'))for(const s of n.specifiers) {
      if(s.imported)imports.set(s.local.name,{file:path.relative(root,path.resolve(path.dirname(path.resolve(root,file)),n.source.value)).replaceAll('\\','/'),name:s.imported.name});
    }
  }
  visit(source.ast,n=>{if(n.type==='VariableDeclarator'&&n.id.type==='Identifier'&&n.init?.type==='NewExpression'&&n.init.callee.type==='Identifier'){const key=n.id.name;if(instances.has(key)&&instances.get(key)!==n.init.callee.name)instances.set(key,null);else instances.set(key,n.init.callee.name);}});
  const c={...source,vars,imports,instances,classes};contexts.set(file,c);return c;
}

function callable(call,c){
  if(call.callee.type==='Identifier'){
    const name=call.callee.name,imported=c.imports.get(name);if(imported&&!sources.has(path.resolve(root,imported.file)))return null;
    const target=imported?context(imported.file):c;
    const n=target.vars.get(imported?.name??name);
    if(n&&['FunctionDeclaration','ArrowFunctionExpression','FunctionExpression'].includes(n.type))return {node:n,c:target};
  }
  if(call.callee.type==='MemberExpression'&&call.callee.object.type==='Identifier'){
    const ctor=c.instances.get(call.callee.object.name);if(!ctor)return null;
    const imported=c.imports.get(ctor);if(imported&&!sources.has(path.resolve(root,imported.file)))return null;
    const target=imported?context(imported.file):c;
    const cls=target.classes.get(imported?.name??ctor),method=cls?.body.body.find(n=>n.type==='MethodDefinition'&&n.key.name===call.callee.property.name);
    if(method)return {node:method.value,c:target};
  }
  return null;
}
const rootBody=n=>n&&(n.type==='Identifier'&&['body','b','payload','raw','input','command'].includes(n.name)||n.type==='AwaitExpression'&&n.argument.type==='CallExpression'&&n.argument.callee.name==='readJson'||n.type==='LogicalExpression'&&rootBody(n.left));
function serviceSchemas(node,c,s,depth=0,seen=new Set()){
  if(depth>3)return [];
  const result=[];
  visit(node,n=>{
    if(n.type!=='CallExpression')return;
    if(n.callee.type==='Identifier'&&n.callee.name==='validate'&&rootBody(n.arguments[1])){
      try{const schema=value(n.arguments[0],c,s);if(schema?.__apiDocumentation?.kind==='object')result.push(schemaOf(schema));}catch{/* Do not guess unresolved dynamic contracts. */}
    }else if(n.arguments.some(rootBody)){
      const next=callable(n,c);if(next){const key=next.c.file+':'+next.node.start;if(!seen.has(key)){seen.add(key);result.push(...serviceSchemas(next.node,next.c,s,depth+1,seen));}}
    }
  });
  return result;
}

// A deliberately limited AST interpreter: never evals source, invokes services,
// reads credentials or treats inferred fields as authoritative required fields.
function value(node,c,s,depth=0) {
  if(!node||depth>18)throw Error('Unresolved static schema');
  const next=n=>value(n,c,s,depth+1);
  if(node.type==='Literal')return node.regex?new RegExp(node.regex.pattern,node.regex.flags):node.value;
  if(node.type==='UnaryExpression'&&node.operator==='-')return -next(node.argument);
  if(node.type==='ArrayExpression')return node.elements.map(next);
  if(node.type==='ObjectExpression') {
    const out={};for(const p of node.properties){if(p.type==='SpreadElement')Object.assign(out,next(p.argument));else {const k=p.computed?next(p.key):p.key.name??p.key.value;out[k]=next(p.value);}}return out;
  }
  if(node.type==='Identifier') {
    if(node.name==='undefined')return undefined;
    if(c.vars.has(node.name))return next(c.vars.get(node.name));
    if(c.imports.has(node.name)){const i=c.imports.get(node.name),other=context(i.file);return value(other.vars.get(i.name),other,s,depth+1);}
  }
  if(node.type==='MemberExpression'&&node.object.type==='Identifier'&&node.object.name==='Number') {
    if(['MIN_SAFE_INTEGER','MAX_SAFE_INTEGER'].includes(node.property.name))return Number[node.property.name];
  }
  if(node.type==='CallExpression'&&node.callee.type==='MemberExpression') {
    const method=node.callee.property.name;
    if(node.callee.object.type==='Identifier'&&node.callee.object.name==='s'&&Object.hasOwn(s,method))return s[method](...node.arguments.map(next));
    if(['optional','nullable','default'].includes(method))return next(node.callee.object)[method](...node.arguments.map(next));
  }
  throw Error('Unresolved static schema '+node.type);
}

export function sourceContract(route,s) {
  const c=context(route.source.file);let registration;
  visit(c.ast,n=>{
    if(n.type==='CallExpression'&&n.arguments?.some(a=>a.type==='Literal'&&a.value===route.pattern)) {
      if(!registration||n.end-n.start<registration.end-registration.start)registration=n;
    }
  });
  let node=registration;
  if(!node) {
    const text=route.handler?.toString(),i=text?c.text.indexOf(text):-1;
    if(i>=0)visit(c.ast,n=>{if(n.start===i&&n.end===i+text.length)node=n;});
  }
  if(!node)return {query:[],body:null,coverage:'unspecified',text:''};
  const text=c.text.slice(node.start,node.end),query=new Set(),fields=new Set();let body=null;
  visit(node,n=>{
    if(n.type==='CallExpression'&&n.callee.type==='MemberExpression'&&['get','getAll'].includes(n.callee.property.name)&&n.callee.object.type==='MemberExpression'&&n.callee.object.property.name==='searchParams'&&typeof n.arguments[0]?.value==='string')query.add(n.arguments[0].value);
    if(n.type==='CallExpression'&&n.callee.type==='Identifier'&&n.callee.name==='validate'&&rootBody(n.arguments[1])) {
      try {const parsed=value(n.arguments[0],c,s);if(n.callee.name==='validate'&&parsed?.__apiDocumentation?.kind==='object')body=schemaOf(parsed);}catch{/* Explicitly retain partial/unspecified coverage below. */}
    }
    if(n.type==='MemberExpression'&&n.object.type==='Identifier'&&['body','b','payload'].includes(n.object.name)) {
      const key=n.computed?n.property.value:n.property.name;if(typeof key==='string'&&key!=='then')fields.add(key);
    }
    if(n.type==='CallExpression'&&n.callee.type==='Identifier'&&['company','companyId'].includes(n.callee.name))query.add('companyId');
  });
  if(!body){
    const found=[...new Map(serviceSchemas(node,c,s).map(v=>[JSON.stringify(v),v])).values()];
    if(found.length){body=found.length===1?found[0]:{anyOf:found,description:'Observed root-body service validator alternatives; the service selects the applicable branch and applies additional business validation.'};return {query:[...query].sort(),body,coverage:'service-validator-derived',text};}
  }
  if(!body&&fields.size)body={type:'object',properties:Object.fromEntries([...fields].sort().map(k=>[k,{description:'Field observed in this route. Type, requiredness and service validation are not fully declared here.'}])),additionalProperties:true,'x-contract-coverage':'observed-fields-only'};
  return {query:[...query].sort(),body,coverage:body?.['x-contract-coverage']??(body?'schema-derived':'unspecified'),text};
}

export function machineRoutes() {
  const c=context('src/app.js'),rows=[];
  visit(c.ast,n=>{
    if(n.type!=='IfStatement')return;
    const condition=c.text.slice(n.test.start,n.test.end);
    const p=condition.match(/url\.pathname\s*===\s*(['"])(.*?)\1/),m=condition.match(/req\.method\s*===\s*['"](GET|POST|PUT|PATCH|DELETE)['"]/);
    if(p&&m&&p[2].startsWith('/api/v1/automation/'))rows.push({method:m[1],pattern:p[2],permission:null,handler:{toString:()=>c.text.slice(n.consequent.start,n.consequent.end)},source:{file:c.file,line:n.loc.start.line},machine:true,branch:n.consequent});
    if(/operationsFactsMatch/.test(condition)&&m)rows.push({method:m[1],pattern:'/api/v1/automation/operations-intake/:id/facts',permission:null,handler:{toString:()=>c.text.slice(n.consequent.start,n.consequent.end)},source:{file:c.file,line:n.loc.start.line},machine:true,branch:n.consequent});
  });
  // Fail instead of silently omitting a newly added out-of-registry handler.
  const seen=new Set(rows.map(r=>r.method+' '+r.pattern));
  if(rows.length!==seen.size||rows.length!==7)throw Error('Automation handler dispatch changed; review machine-route coverage.');
  return rows;
}

export function example(schema) {
  if(schema.default!==undefined)return schema.default;
  if(schema.enum?.length)return schema.enum[0];
  if(schema.type==='object'){
    const required=new Set(schema.required??[]),branch=(schema.anyOf??schema.oneOf??[])[0];
    for(const name of branch?.required??[])required.add(name);
    const observed=schema['x-contract-coverage']==='observed-fields-only';
    return Object.fromEntries(Object.entries(schema.properties??{}).filter(([key,value])=>required.has(key)||value.default!==undefined||observed).map(([k,v])=>[k,example(v)]));
  }
  if(schema.oneOf||schema.anyOf)return example((schema.oneOf??schema.anyOf)[0]);
  if(schema.type==='array')return schema.minItems>0?[example(schema.items??{})]:[];
  if(schema.type==='integer'||schema.type==='number')return Math.max(schema.minimum??0,1);
  if(schema.type==='boolean')return false;
  if(schema.type==='string') {
    if(schema.format==='uuid')return '00000000-0000-4000-8000-000000000000';
    if(schema.format==='email')return 'sample@example.test';
    if(schema.format==='date')return '2000-01-01';
    if(schema.format==='date-time')return '2000-01-01T00:00:00.000Z';
    if(schema.pattern?.includes('\\d{1,14}'))return '0.000000';
    return 'REPLACE_ME';
  }
  return null;
}
