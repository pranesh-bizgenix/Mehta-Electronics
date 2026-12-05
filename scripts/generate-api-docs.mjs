import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import SwaggerParser from '@apidevtools/swagger-parser';
import {discoverRoutes,root,sources,visit} from './api-docs/registry.mjs';
import {schemaOf,sourceContract,machineRoutes,example,schemaModel} from './api-docs/contracts.mjs';
import {renderReference} from './api-docs/reference.mjs';
import {assertReviewedSources,reviewedContract,reviewedSourceFingerprints} from './api-docs/reviewed-contracts.mjs';
import {bulkOrderInvoiceRequestSchema,bulkOrderInvoiceReceiptSchema} from '../src/modules/billing/bulk-openapi.js';

const methods=['get','post','put','patch','delete','head','options'];
const json=value=>JSON.stringify(value,null,2)+'\n';
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const oasPath=value=>value.replace(/:([A-Za-z][A-Za-z0-9_]*)/g,'{$1}');
// Existing department contracts include JSON-Schema null-only branches and
// empty required arrays. Express those faithfully in the OpenAPI 3.0 dialect.
function openApiDialect(value){
  if(Array.isArray(value))return value.map(openApiDialect);
  if(!value||typeof value!=='object')return value;
  const out={};
  for(const [key,v]of Object.entries(value)){
    if(key==='required'&&Array.isArray(v)&&!v.length)continue;
    if(key==='$schema')continue;
    out[key]=openApiDialect(v);
  }
  if(out.type==='null'){out.type='string';out.nullable=true;out.enum=[null];}
  if(out.nullable===true){
    if(Array.isArray(out.enum)&&!out.enum.includes(null))out.enum.push(null);
    if(out.type===undefined){
      delete out.nullable;
      if(out.oneOf||out.anyOf||out.allOf)return {anyOf:[out,{type:'string',nullable:true,enum:[null]}]};
    }
  }
  return out;
}
const titles={auth:'Authentication',customers:'Customers',items:'Items and price lists',quotations:'Quotations',orders:'Sales orders',enquiries:'Enquiries',sourcing:'Supplier sourcing',procurement:'Purchasing',purchasing:'Purchasing',billing:'Billing',collections:'Collections',payables:'Supplier payments',warehouse:'Warehouse',logistics:'Logistics and store',reports:'Business reports',users:'Users',roles:'Roles and permissions',tasks:'Tasks',work:'Work queues',messages:'Outbound drafts',audit:'Audit',support:'Customer support',portals:'Partner portals',performance:'Employee performance',rules:'Business rules',dispatch:'Dispatch',stock:'Stock'};
function tagFor(p){if(p.startsWith('/api/v1/automation/'))return 'Automation service API';if(/^\/api\/(connectors|ingest)\//.test(p))return 'Tally connector API';if(p.startsWith('/api/tally-write'))return 'Tally write controls';if(p.startsWith('/api/tally')||p.startsWith('/tally/'))return 'Tally read and reconciliation';const parts=p.replace(/^\/api\/(?:crm\/|v1\/)?/,'').split('/');return titles[parts[0]]??parts[0].split('-').map(w=>w[0]?.toUpperCase()+w.slice(1)).join(' ');}

function parameters(schema,where){return Object.entries(schema?.properties??{}).map(([name,value])=>({name,in:where,required:where==='path'||(schema.required??[]).includes(name),schema:value}));}
function mediaFor(r,text){if(/(?:\/pdf|\.pdf)$/.test(r.pattern)||/['"]application\/pdf['"]/.test(text))return 'application/pdf';if(/\/print$/.test(r.pattern))return 'text/html';if(/(?:\.csv|\/error-report)$/.test(r.pattern)||/['"]text\/csv/.test(text))return 'text/csv';if(/\.xlsx$/.test(r.pattern))return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';if(/\.writeHead\(/.test(text)&&/\.end\(/.test(text))return '*/*';return 'application/json';}

export async function buildDocumentation(){
  assertReviewedSources();
  const routes=[...await discoverRoutes(),...machineRoutes()];
  const s=schemaModel;
  const sales=await import('../src/modules/sales-intake/openapi.js'),ops=await import('../src/modules/operations-intake/openapi.js'),accounts=await import('../src/modules/accounts-intake/openapi.js'),support=await import('../src/modules/support-intake/openapi.js');
  const known={
    '/api/crm/support-intake/:id/cases':[support.supportCaseCommandSchema,support.supportCaseReceiptSchema],
    '/api/crm/billing/order-batch':[bulkOrderInvoiceRequestSchema,bulkOrderInvoiceReceiptSchema],
    '/api/v1/automation/intake':[sales.salesIntakeRequestSchema,sales.salesIntakeReceiptSchema],
    '/api/v1/automation/operations-intake':[ops.operationsRequestSchema,ops.operationsReceiptSchema],
    '/api/v1/automation/accounts-intake':[accounts.accountsRequestSchema,accounts.accountsReceiptSchema],
    '/api/v1/automation/customer-support/intake':[support.supportRequestSchema,support.supportReceiptSchema]
  };
  const paths={},inventory=[],shadowed=[];
  for(const r of routes){
    const p=oasPath(r.pattern),method=r.method.toLowerCase();
    if(!methods.includes(method))throw Error('Unknown HTTP method '+method);
    paths[p]??={};
    if(paths[p][method]){shadowed.push({method:r.method,path:r.pattern,source:r.source,effectiveSource:paths[p][method]['x-source']});continue;}
    const inferred=sourceContract(r,s),def=r.__apiDefinition;
    let body=def?.body?schemaOf(def.body):inferred.body;
    let bodyCoverage=def?.body?'validator-derived':inferred.coverage;
    const reviewed=reviewedContract(r.method,r.pattern);
    if(reviewed){body=reviewed.body;bodyCoverage='reviewed-core-contract';}
    if(known[r.pattern]&&r.method==='POST'){body=known[r.pattern][0];bodyCoverage='existing-openapi-contract';}
    if(r.pattern==='/api/auth/login') {body={type:'object',required:['email','password'],properties:{email:{type:'string',format:'email'},password:{type:'string',writeOnly:true}},additionalProperties:true};bodyCoverage='reviewed-auth-contract';}
    const changesState=!['GET','HEAD','OPTIONS'].includes(r.method);
    if(!changesState)bodyCoverage='not-applicable';
    const legacyAlias=r.pattern.startsWith('/tally/'),canonicalPath=legacyAlias?'/api'+r.pattern:null;
    const connector=/^\/api\/(connectors|ingest)\//.test(r.pattern);
    const handshake=connector&&['/api/connectors/pair','/api/connectors/refresh'].includes(r.pattern);
    const auth=r.machine?'service-bearer':connector?(handshake?'connector-handshake':'connector-bearer'):r.permission?'staff-session':'public-or-optional-session';
    const scope=r.machine?r.handler.toString().match(/scope:\s*['"]([^'"]+)/)?.[1]:null;
    const security=auth==='staff-session'?[{StaffSession:[]}]:auth==='service-bearer'?[{AutomationBearer:[]}]:auth==='connector-bearer'?[{ConnectorBearer:[]},{LegacyConnectorToken:[],LegacyConnectorOrganisation:[]}]:[];
    const query=def?.query?parameters(schemaOf(def.query),'query'):inferred.query.map(name=>({name,in:'query',required:false,schema:{type:'string'},description:'Observed query field. Service-level validation, scope and additional fields may apply.'}));
    if(r.machine&&!query.some(x=>x.name==='companyId'))query.unshift({name:'companyId',in:'query',required:true,schema:{type:'string',format:'uuid'},description:'Exactly one configured company; duplicate values are rejected.'});
    if(r.machine){const c=query.find(x=>x.name==='companyId');c.required=true;c.schema={type:'string',format:'uuid'};}
    const params=def?.params?parameters(schemaOf(def.params),'path'):[];
    for(const name of [...r.pattern.matchAll(/:([A-Za-z][A-Za-z0-9_]*)/g)].map(m=>m[1]))if(!params.some(x=>x.name===name))params.push({name,in:'path',required:true,schema:{type:'string'},description:'Use an actual authorised record identifier; format is validated by the endpoint/service.'});
    if(changesState&&auth==='staff-session')params.push({$ref:'#/components/parameters/CsrfToken'});
    if(def?.idempotency||r.machine&&r.method==='POST')params.push({name:'Idempotency-Key',in:'header',required:def?.idempotency==='required',schema:{type:'string',...(def?.idempotency?{minLength:8,maxLength:200}:{})},description:def?.idempotency?'Reuse only for the same request; changed payloads conflict.':'Department-specific delivery deduplication rules apply. See the payload event/request identifiers.'});
    const sourceText=def?.handler?.toString()??(inferred.text||r.handler.toString());
    const contentType=mediaFor(r,sourceText),statuses=new Set();
    // Only claim a success status observed in the handler/definition; the full
    // response shape stays unconstrained unless an existing contract supplies it.
    for(const m of sourceText.matchAll(/(?:status\s*:\s*|json\([^,]+,\s*)(20[0-9])/g))statuses.add(m[1]);
    if(!statuses.size)statuses.add('200');
    if(reviewed){statuses.clear();statuses.add(String(reviewed.status));}
    if(known[r.pattern]&&r.method==='POST'){statuses.add('200');statuses.add('201');}
    let responseSchema=reviewed?reviewed.response:known[r.pattern]&&r.method==='POST'?{type:'object',properties:{data:known[r.pattern][1]}}:contentType==='application/json'?{}:{type:'string',...(contentType!=='text/html'?{format:'binary'}:{})};
    const responses=Object.fromEntries([...statuses].sort().map(status=>[status,{description:'Success. '+(contentType==='application/json'&&!known[r.pattern]?'Exact service payload is not completely declared in the route; consult the linked source.':'Content type and existing document/business gates apply.'),content:{[contentType]:{schema:responseSchema}}}]));
    responses.default={$ref:connector?'#/components/responses/ConnectorError':'#/components/responses/ApiError'};
    const description=[`${r.method} ${r.pattern}`,legacyAlias?`REGISTERED LEGACY ALIAS: the current combined server forwards /api/*, not /tally/*. Use ${canonicalPath}. This legacy entry is preserved for completeness and is skipped by the collection.`:null,`Declared route permission: ${r.permission??(r.machine?scope:'none (additional handler checks can still apply)')}.`,`Authentication: ${auth}.`,reviewed?`Reviewed service contract (${reviewed.source}): ${reviewed.notes} Canonical fields and the success envelope are documented; additional conditional service rules still apply.`:null,r.featureFlag?`Requires ${r.featureFlag}=true. Default OFF: route is unavailable (404).`:null,auth==='staff-session'?`MFA, password-change, live role matrix, company/record scope, maker-checker and business configuration checks still apply. ${def?.mfaExempt?'This route is exempt from the MFA-completion gate; it still requires authentication.':'No MFA exemption is granted by this documentation.'}`:null,bodyCoverage==='unspecified'&&changesState?'Request contract is not fully declared at this route; the placeholder body is not a valid business request. Review source/service validation before use.':null,`Source: ${r.source.file}:${r.source.line}.`,`Body contract coverage: ${bodyCoverage}. Query coverage: ${def?.query?'validator-derived':'observed fields only; service validation may require additional fields'}.`,`This is source-derived documentation, not proof of deployed endpoint acceptance.`].filter(Boolean).join('\n\n');
    const op={tags:[tagFor(r.pattern)],summary:r.method+' '+r.pattern,operationId:method+'_'+p.replace(/[^A-Za-z0-9]+/g,'_').replace(/^_|_$/g,'')+'_'+hash(r.method+' '+r.pattern).slice(0,8),description,security,parameters:[...params,...query],responses,'x-source':r.source,'x-permission':r.permission??null,'x-authentication':auth,'x-machine-scope':scope??null,'x-mfa-exempt':Boolean(def?.mfaExempt??r.mfaExempt),'x-feature-flag':r.featureFlag??null,'x-request-contract-coverage':bodyCoverage,'x-query-contract-coverage':def?.query?'validator-derived':'observed-only','x-response-contract-coverage':known[r.pattern]?'existing-openapi-contract':contentType!=='application/json'?'media-type-derived':'unspecified'};
    if(changesState)op.requestBody={required:Boolean(body),content:{'application/json':{schema:body??{description:'Unspecified route contract. Replace with validated endpoint-specific fields; an empty object is not claimed to be a valid request.'},example:example(body??{type:'object'})}}};
    if(legacyAlias){op.deprecated=true;op['x-canonical-path']=canonicalPath;}
    if(reviewed){op['x-reviewed-service-source']=reviewed.source;op['x-response-contract-coverage']='reviewed-service-envelope';}
    paths[p][method]=op;inventory.push({method:r.method,path:r.pattern,operationId:op.operationId,tag:op.tags[0],permission:op['x-permission'],authentication:auth,scope:scope??null,featureFlag:r.featureFlag??null,legacyAlias,canonicalPath,bodyCoverage,queryCoverage:op['x-query-contract-coverage'],responseCoverage:op['x-response-contract-coverage'],source:r.source});
  }
  const tags=[...new Set(inventory.map(r=>r.tag))].sort().map(name=>({name}));
  const spec={openapi:'3.0.3',info:{title:'Mehta ControlDesk — Complete Backend API',version:'1.0.0',description:'Source-derived endpoint reference for the existing CRM. Covers effective registered routes, compatibility aliases, feature-flagged email automation and the seven machine-dispatch endpoints. Some legacy request/query/response schemas are partial or unspecified: x-*-contract-coverage and the coverage report expose this explicitly. Examples are fictional editing templates, not valid business records. No database or external request is made to generate these documents.'},servers:[{url:'http://127.0.0.1:3000',description:'Existing local CRM listener (database configuration is unchanged)'},{url:'https://mehta-controldesk.vercel.app',description:'Existing live deployment; source docs may include changes not yet deployed'}],tags,paths,components:{securitySchemes:{StaffSession:{type:'apiKey',in:'cookie',name:'crm_session',description:'HttpOnly session cookie set by normal login. Complete MFA when required; do not bypass it.'},AutomationBearer:{type:'http',scheme:'bearer',description:'Scoped company-bound automation service credential; cannot access staff/connector endpoints.'},ConnectorBearer:{type:'http',scheme:'bearer',description:'Existing paired connector access token; refresh through the existing connector protocol.'},LegacyConnectorToken:{type:'apiKey',in:'header',name:'x-gi-token'},LegacyConnectorOrganisation:{type:'apiKey',in:'header',name:'x-gi-org'}},parameters:{CsrfToken:{name:'x-csrf-token',in:'header',required:true,schema:{type:'string'},description:'csrfToken returned by normal login or session read. Cookies alone are insufficient for staff mutations.'}},schemas:{ApiError:{type:'object',required:['error','code'],properties:{error:{type:'string'},code:{type:'string'},details:{},correlationId:{type:'string'}}},ConnectorError:{type:'object',required:['error'],properties:{error:{type:'string'},details:{}}}},responses:{ApiError:{description:'Controlled error: 400 invalid input; 401 missing session; 403 permission/MFA/CSRF/scope; 404 absent/disabled route or record; 405 method; 409 policy/version/duplicate/approval conflict; 413 payload size; 422 validation; 429 rate limit; 500/503 internal/unavailable. Availability of each status depends on the endpoint.',content:{'application/json':{schema:{$ref:'#/components/schemas/ApiError'}}}},ConnectorError:{description:'Existing connector error protocol. Pairing, refresh and authentication have their own checks.',content:{'application/json':{schema:{$ref:'#/components/schemas/ConnectorError'}}}}}}};
  const standardSpec=openApiDialect(spec);
  await SwaggerParser.validate(structuredClone(standardSpec),{resolve:{external:false}});
  const coverage={registeredRouteEntries:routes.length,effectiveOperations:inventory.length,paths:Object.keys(paths).length,groups:tags.length,featureFlaggedOperations:inventory.filter(r=>r.featureFlag).length,machineDispatchOperations:inventory.filter(r=>r.authentication==='service-bearer').length,bodyContracts:Object.fromEntries([...new Set(inventory.map(x=>x.bodyCoverage))].sort().map(k=>[k,inventory.filter(x=>x.bodyCoverage===k).length])),responseContracts:Object.fromEntries([...new Set(inventory.map(x=>x.responseCoverage))].sort().map(k=>[k,inventory.filter(x=>x.responseCoverage===k).length])),shadowedRoutes:shadowed,sourceFingerprint:hash([...sources.values()].map(s=>s.file+'\n'+s.text.replaceAll('\r\n','\n')).sort().join('\n')),limits:['Generation does not call endpoints, execute handlers, query a database, send email or start schedulers.','Coverage is all discovered effective backend operations, not a claim that every legacy schema is complete or deployed/tested.','Request examples contain placeholders and may be intentionally invalid until edited.','Dynamic live role grants, policies, provider credentials and database IDs are not embedded.']};
  coverage.legacyAliasesOutsideCurrentApiForwarder=inventory.filter(r=>r.legacyAlias).length;
  coverage.apiForwardedOperations=inventory.filter(r=>!r.legacyAlias).length;
  coverage.reviewedSourceFingerprints=reviewedSourceFingerprints;
  return {spec:standardSpec,inventory,coverage};
}

export function postmanArtifacts(spec,inventory){
  const variables=new Map(Object.entries({baseUrl:'http://127.0.0.1:3000',allowWrites:'false',allowExternalActions:'false',csrfToken:'',loginEmail:'',loginPassword:'',mfaCode:'',automationToken:'',connectorAccessToken:'',idempotencyKey:'',companyId:'',id:''}));
  const folders=new Map();
  for(const r of inventory){
    const op=spec.paths[oasPath(r.path)][r.method.toLowerCase()],header=[{key:'Accept',value:Object.keys(op.responses[Object.keys(op.responses).find(k=>k!=='default')].content)[0]}],isAuth=['/api/auth/login','/api/auth/logout','/api/v1/auth/verify-otp'].includes(r.path);
    const mutation=!['GET','HEAD','OPTIONS'].includes(r.method),external=/(?:^|[/.:-])(?:send|dispatch|issue|post|pair|claim|authorize|result|sync|activate|revoke|actions?|decision|approve|submit)(?:[/.:-]|$)/i.test(r.path)||/(?:^|\.)(?:approve|review)$/.test(r.permission??'')||/^\/api\/(?:tally|connectors|ingest)/.test(r.path)||/^\/api\/v1\/(?:messages|automation)\//.test(r.path)||r.authentication.startsWith('connector');
    if(mutation&&r.authentication==='staff-session')header.push({key:'x-csrf-token',value:'{{csrfToken}}'});
    if(op.parameters.some(p=>p.name==='Idempotency-Key'))header.push({key:'Idempotency-Key',value:'{{idempotencyKey}}',disabled:!op.parameters.find(p=>p.name==='Idempotency-Key').required,description:'Set a deliberate stable key for this operation; reuse only for an identical retry.'});
    const query=op.parameters.filter(p=>p.in==='query').map(p=>{if(!variables.has(p.name))variables.set(p.name,'');return {key:p.name,value:'{{'+p.name+'}}',disabled:!p.required,description:p.description??'See request schema.'};});
    const pathname=r.path.replace(/:([A-Za-z][A-Za-z0-9_]*)/g,(_m,name)=>{if(!variables.has(name))variables.set(name,'');return '{{'+name+'}}';});
    const raw='{{baseUrl}}'+pathname+(query.filter(q=>!q.disabled).length?'?'+query.filter(q=>!q.disabled).map(q=>q.key+'='+q.value).join('&'):'');
    const request={method:r.method,header,url:{raw,host:['{{baseUrl}}'],path:pathname.slice(1).split('/'),...(query.length?{query}:{})},description:op.description,auth:r.authentication==='service-bearer'?{type:'bearer',bearer:[{key:'token',value:'{{automationToken}}',type:'string'}]}:r.authentication==='connector-bearer'?{type:'bearer',bearer:[{key:'token',value:'{{connectorAccessToken}}',type:'string'}]}:{type:'noauth'}};
    if(op.requestBody){let body=op.requestBody.content['application/json'].example;if(r.path==='/api/auth/login')body={email:'{{loginEmail}}',password:'{{loginPassword}}'};if(r.path==='/api/v1/auth/verify-otp')body={code:'{{mfaCode}}'};request.body={mode:'raw',raw:JSON.stringify(body,null,2),options:{raw:{language:'json'}}};header.push({key:'Content-Type',value:'application/json'});}
    const guard=[`const mutation = ${mutation&&!isAuth};`,`const externalAction = ${mutation&&external};`,`const legacyAlias = ${r.legacyAlias};`,"const permitted = !legacyAlias && (!mutation || pm.environment.get('allowWrites') === 'true') && (!externalAction || pm.environment.get('allowExternalActions') === 'true');","if (!permitted) {","  if (pm.execution && typeof pm.execution.skipRequest === 'function') pm.execution.skipRequest();","  else { pm.request.url.update('https://writes-disabled.invalid/'); throw new Error('Request blocked: use the canonical /api route and explicit write flags in a current Postman version.'); }","}"];
    const events=[{listen:'prerequest',script:{type:'text/javascript',exec:guard}}];
    if(['/api/auth/login','/api/auth/me'].includes(r.path))events.push({listen:'test',script:{type:'text/javascript',exec:["if (pm.response.code === 200) { const body = pm.response.json(); if (body.csrfToken) pm.environment.set('csrfToken', body.csrfToken); }",'// The Postman cookie jar retains the HttpOnly session cookie. Complete MFA normally when required.']}});
    if(r.path==='/api/auth/logout')events.push({listen:'test',script:{type:'text/javascript',exec:["if (pm.response.code === 200) pm.environment.unset('csrfToken');"]}});
    if(!folders.has(r.tag))folders.set(r.tag,[]);folders.get(r.tag).push({name:r.method+' '+r.path,request,event:events,response:[]});
  }
  const collection={info:{name:'mehta control',schema:'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',description:'All effective source backend routes. Import the companion blank environment. Default write guards prevent mutations; login/logout/normal OTP verification are allowed. Do not run the whole collection against live business data. Descriptions expose partial schemas and source locations. No passwords, tokens or business IDs are included.'},item:[...folders].sort(([a],[b])=>a.localeCompare(b,'en')).map(([name,item])=>({name,item}))};
  const environment={name:'Mehta ControlDesk — configure privately',values:[...variables].sort(([a],[b])=>a.localeCompare(b,'en')).map(([key,value])=>({key,value,enabled:true,type:/token|password|mfaCode/i.test(key)?'secret':'default'})),_postman_variable_scope:'environment'};
  return {collection,environment};
}

export async function generate({check=false,output=path.join(root,'docs/api')}={}){
  const {spec,inventory,coverage}=await buildDocumentation(),{collection,environment}=postmanArtifacts(spec,inventory);
  const files={'openapi.json':json(spec),'Mehta-ControlDesk.postman_collection.json':json(collection),'Mehta-ControlDesk.postman_environment.json':json(environment),'route-inventory.json':json(inventory),'coverage.json':json(coverage),'index.html':renderReference(spec,inventory,coverage,{collection,environment})};
  if(check){const stale=Object.entries(files).filter(([name,value])=>!fs.existsSync(path.join(output,name))||fs.readFileSync(path.join(output,name),'utf8')!==value).map(([name])=>name);if(stale.length)throw Error('API documentation is stale: '+stale.join(', ')+'. Run npm run api:docs.');}
  else {fs.mkdirSync(output,{recursive:true});for(const [name,value] of Object.entries(files))fs.writeFileSync(path.join(output,name),value);}
  return coverage;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const result=await generate({check:process.argv.includes('--check')});
  console.log(JSON.stringify({mode:process.argv.includes('--check')?'CHECK':'GENERATE',operations:result.effectiveOperations,groups:result.groups,featureFlagged:result.featureFlaggedOperations,shadowed:result.shadowedRoutes.length}));
}
