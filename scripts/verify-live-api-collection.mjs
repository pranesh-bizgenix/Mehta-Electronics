// Explicit, manually invoked live QA. Never run this from the normal test suite.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {request} from 'playwright';

if(!process.argv.includes('--run-live'))throw Error('Use --run-live only for an authorised live QA run.');
const base='https://mehta-controldesk.vercel.app';
const out='C:/Users/aahan/Contacts/Desktop/Mehta-ControlDesk-Postman-Live-API-QA-2026-12-03';
fs.mkdirSync(out,{recursive:true});
const tag='ZZTEST_API_20261203_'+crypto.randomUUID().slice(0,8),reason=tag+' authorised API verification';
const spec=JSON.parse(fs.readFileSync('docs/api/openapi.json','utf8'));
const inventory=JSON.parse(fs.readFileSync('docs/api/route-inventory.json','utf8'));
const saved=JSON.parse(fs.readFileSync('.vercel/acceptance/live-api-auth.private.json','utf8'));
const api=await request.newContext({baseURL:base,storageState:saved.storageState,timeout:20000});
const me=await (await api.get('/api/auth/me')).json();
if(me.user?.role!=='MANAGER'||me.mfa?.required&&!me.mfa?.verified||me.user?.mustChangePassword)throw Error('An authorised normal Manager session is required; security settings will not be bypassed.');
const csrf=me.csrfToken??saved.csrfToken,records=[],fixtures={},byPrefix=new Map();
const perms=new Set(me.permissions??[]),owned=new Set();
const opOf=r=>spec.paths[r.path.replace(/:([A-Za-z][A-Za-z0-9_]*)/g,'{$1}')][r.method.toLowerCase()];
const matchers=inventory.map(r=>({...r,matcher:new RegExp('^'+r.path.split('/').map(s=>s.startsWith(':')?'[^/]+':s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('/')+'$')}));
const logFile=path.join(out,'requests.jsonl');fs.writeFileSync(logFile,'');
function log(row){if(row.method&&row.path)row.operationId??=matchers.find(r=>r.method===row.method&&r.matcher.test(row.path.split('?')[0]))?.operationId;records.push(row);fs.appendFileSync(logFile,JSON.stringify(row)+'\n');if(records.length%25===0)console.log(JSON.stringify({completed:records.length,phase:row.phase,failures:records.filter(r=>r.result==='FAIL').length}));}
async function send(method,url,data,{phase='POSITIVE_TEST_RECORD',expected=null,record=true,headers={},jsonBody=true}={}){
  if(!url.startsWith('/api/')||url.startsWith('//'))throw Error('Only this CRM API is allowed.');
  const start=Date.now();let response,body,bytes;
  try{
    response=await api.fetch(url,{method,...(data===undefined?{}:{data:jsonBody?JSON.stringify(data):data}),headers:{...(data===undefined?{}:{'content-type':'application/json'}),...headers},maxRedirects:0});
    bytes=await response.body();const type=response.headers()['content-type']??'';
    if(type.includes('json'))try{body=JSON.parse(bytes.toString());}catch{}
    const status=response.status(),ok=status>=200&&status<300;
    const result=expected?(expected.includes(status)?'PASS':status>=500||ok?'FAIL':'BLOCKED'):ok?'PASS':status>=500?'FAIL':'BLOCKED';
    const row={phase,method,path:url,status,result,expected:expected??'Successful operation on an authorised TEST record; otherwise document prerequisite',code:body?.code??null,correlationId:body?.correlationId??null,contentType:type,bytes:bytes.length,durationMs:Date.now()-start,pdfMagic:type.includes('application/pdf')?bytes.subarray(0,5).toString()==='%PDF-':null};
    if(record)log(row);
    return {status,ok,body,row};
  }catch{const row={phase,method,path:url,status:null,result:'BLOCKED',code:'NETWORK_OR_TIMEOUT',durationMs:Date.now()-start};if(record)log(row);return {ok:false,status:null,row};}
}
const dataOf=r=>r.body?.data;
const write=(method,url,data,opts={})=>send(method,url,data,{...opts,headers:{'x-csrf-token':csrf,'Idempotency-Key':crypto.randomUUID(),...opts.headers}});
const rowsOf=b=>Array.isArray(b?.data)?b.data:Array.isArray(b?.data?.data)?b.data.data:[];
function seed(prefix,b){const rows=rowsOf(b),row=rows.find(r=>JSON.stringify(r).includes(tag))??rows.find(r=>r&&typeof r==='object'&&r.id!=null);if(row)byPrefix.set(prefix,row);}
function template(r){const body=structuredClone(opOf(r).requestBody?.content?.['application/json']?.example??{});if(body&&typeof body==='object'&&!Array.isArray(body))for(const k of ['title','name','subject','reason','notes'])if(Object.hasOwn(body,k))body[k]=reason;return body;}
function resolve(r,missing=false){
  let resolved='';
  for(const segment of r.path.split('/').slice(1)){
    if(!segment.startsWith(':')){resolved+='/'+segment;continue;}
    const key=segment.slice(1);let value;
    const known=!missing?byPrefix.get(resolved):null;
    if(key==='id'&&known?.id!=null)value=known.id;
    else if(key==='record'&&!missing&&known?.id!=null)value=known.id;
    else if(['kind','entity'].includes(key))value='customers';
    else if(key==='tab')value='enquiries';
    else if(key==='format')value='pdf';
    else if(key==='department')value='SALES';
    else if(key==='workflow')value='SALES';
    else if(key==='role')value='MANAGER';
    else if(key==='key')value='ZZTEST_MISSING_API_KEY';
    else {
      const p=opOf(r).parameters.find(p=>p.in==='path'&&p.name===key);
      const uuid=p?.schema?.format==='uuid'||r.path.startsWith('/api/v1/')&&!/^\/api\/v1\/(customers|users|roles|items)\//.test(r.path);
      value=uuid?'00000000-0000-4000-8000-000000000000':'2147483647';
    }
    resolved+='/'+encodeURIComponent(String(value));
  }
  const query=new URLSearchParams();
  for(const p of opOf(r).parameters.filter(p=>p.in==='query')){
    if(p.name==='companyId'&&fixtures.companyId)query.set(p.name,fixtures.companyId);
    else if(p.name==='page')query.set(p.name,'1');
    else if(p.name==='pageSize')query.set(p.name,'5');
    else if(['from','to'].includes(p.name))query.set(p.name,p.name==='from'?'2026-12-01':'2026-12-03');
    else if(p.required)query.set(p.name,String(p.schema?.enum?.[0]??p.schema?.default??(p.schema?.type==='integer'?1:'ZZTEST_MISSING')));
  }
  if(r.authentication==='service-bearer'&&!query.has('companyId'))query.set('companyId',fixtures.companyId??'00000000-0000-4000-8000-000000000000');
  return resolved+(query.size?'?'+query:'');
}
async function positiveFixtures(){
  const c=await write('POST','/api/crm/customers',{name:tag+' CUSTOMER',creditLimit:'0.000000',creditDays:0,ownerId:me.user.id,status:'ACTIVE',notes:reason,reason});
  if(c.ok){fixtures.customer=dataOf(c);owned.add('customer:'+fixtures.customer.id);byPrefix.set('/api/crm/customers',fixtures.customer);byPrefix.set('/api/v1/customers',fixtures.customer);}
  const t=await write('POST','/api/v1/tasks',{title:tag+' TASK',description:reason,ownerUserId:me.user.id,department:'SALES'});
  if(t.ok){fixtures.task=dataOf(t);byPrefix.set('/api/v1/tasks',fixtures.task);owned.add('task:'+fixtures.task.id);}
  if(fixtures.customer){
    const id=fixtures.customer.id;
    const addressValue={label:tag+' DELIVERY',kind:'DELIVERY',line1:'TEST location only',city:'TEST city',stateCode:'33',countryCode:'IN',isDefault:false};
    const a=await write('POST',`/api/v1/customers/${id}/addresses`,{value:addressValue,reason});if(a.ok){fixtures.address=dataOf(a);byPrefix.set(`/api/v1/customers/${id}/addresses`,fixtures.address);}
    const activity=await write('POST',`/api/v1/customers/${id}/activities`,{value:{kind:'NOTE',title:tag+' NOTE',notes:reason,occurredAt:'2026-12-02T12:00:00.000Z',ownerId:me.user.id},reason});if(activity.ok)fixtures.activity=dataOf(activity);
    const opportunity=await write('POST',`/api/v1/customers/${id}/opportunities`,{value:{title:tag+' OPPORTUNITY',stage:'NEW',notes:reason,ownerId:me.user.id},reason});if(opportunity.ok)fixtures.opportunity=dataOf(opportunity);
    const items=await send('GET','/api/crm/items?page=1&pageSize=5');const item=rowsOf(items.body).find(x=>x.status==='ACTIVE');
    if(item){
      const q=await write('POST','/api/crm/quotations',{customerId:id,companyId:fixtures.companyId,validUntil:'2026-12-31',placeOfSupply:'33',supplyType:'DOMESTIC_STANDARD',lines:[{itemId:item.id,quantity:'1',unitPrice:'0.000000',discountPercent:'0',taxPercent:'0'}],notes:reason,reason});
      if(q.ok){fixtures.quotation=dataOf(q);byPrefix.set('/api/crm/quotations',fixtures.quotation);}
      await write('POST','/api/crm/orders',{customerId:id,poNumber:tag+'-PO',poDate:'2026-12-03',placeOfSupply:'33',supplyType:'DOMESTIC_STANDARD',poTotal:'0.00',lines:[{itemId:item.id,partCode:item.part_code,quantity:'1',unitPrice:'0',uom:item.uom}],notes:reason,reason},{phase:'EXPECTED_ONBOARDING_GATE',expected:[409]});
    }
  }
}
async function cleanup(){
  console.log('Cleaning up only this run’s TEST records through existing APIs');
  if(fixtures.customer){
    const id=fixtures.customer.id;
    if(fixtures.address)await write('POST',`/api/v1/customers/${id}/addresses/${fixtures.address.id}/archive`,{version:fixtures.address.version,reason},{phase:'TEST_CLEANUP'});
    if(fixtures.activity)await write('POST',`/api/v1/customers/${id}/activities/${fixtures.activity.id}/archive`,{version:fixtures.activity.version,reason},{phase:'TEST_CLEANUP'});
    if(fixtures.opportunity)await write('PUT',`/api/v1/customers/${id}/opportunities/${fixtures.opportunity.id}`,{version:fixtures.opportunity.version,value:{title:tag+' OPPORTUNITY',stage:'LOST',ownerId:me.user.id,notes:reason,closeReason:reason+'; test closed without a sale.'},reason},{phase:'TEST_CLEANUP'});
    if(fixtures.quotation){const q=await send('GET',`/api/crm/quotations/${fixtures.quotation.id}`);if(q.ok)await write('POST',`/api/crm/quotations/${fixtures.quotation.id}/actions`,{action:'CANCEL',version:dataOf(q).version,reason},{phase:'TEST_CLEANUP'});}
    await write('PATCH',`/api/crm/customers/${id}`,{status:'INACTIVE',reason},{phase:'TEST_CLEANUP'});
  }
  if(fixtures.task){const t=await send('GET',`/api/v1/tasks/${fixtures.task.id}`);if(t.ok)await write('POST',`/api/v1/tasks/${fixtures.task.id}/archive`,{version:(dataOf(t).task??dataOf(t)).version,reason},{phase:'TEST_CLEANUP'});}
}
try{
  const companies=await send('GET','/api/tally/companies');const company=rowsOf(companies.body).find(x=>/MEHTA/i.test(x.name))??rowsOf(companies.body)[0];fixtures.companyId=company?.id;
  console.log('Verifying staff write guards before constructing TEST records');
  for(const r of inventory.filter(r=>!r.legacyAlias&&!['GET','HEAD','OPTIONS'].includes(r.method)&&r.authentication==='staff-session')){
    const result=await send(r.method,resolve(r,true),template(r),{phase:perms.has(r.permission)||r.permission==='authenticated'?'NEGATIVE_MISSING_CSRF':'NEGATIVE_PERMISSION',expected:[403]});
    result.row.operationId=r.operationId;
    if(result.status===404)result.row.reason='Source route unavailable on this deployment; not proof of a successful guard.';
    if(result.status>=200&&result.status<300)throw Error('A staff mutation unexpectedly succeeded without CSRF; stop further execution.');
  }
  await positiveFixtures();
  console.log('Reading all registered API GET operations with authorised/available context');
  const gets=inventory.filter(r=>r.method==='GET'&&!r.legacyAlias).sort((a,b)=>(a.path.match(/:/g)??[]).length-(b.path.match(/:/g)??[]).length);
  for(const r of gets){const url=resolve(r),result=await send('GET',url,undefined,{phase:'LIVE_READ'});result.row.operationId=r.operationId;if(result.ok)seed(url.split('?')[0],result.body);}
  for(const r of inventory.filter(r=>r.authentication==='service-bearer'&&r.method!=='GET'))await send(r.method,resolve(r),template(r),{phase:'NEGATIVE_MISSING_SERVICE_CREDENTIAL',expected:[401,403,429]});
  for(const r of inventory.filter(r=>r.authentication.startsWith('connector')&&!['GET','HEAD','OPTIONS'].includes(r.method)))await send(r.method,resolve(r),{},{phase:'NEGATIVE_MISSING_CONNECTOR_CREDENTIAL',expected:[400,401,403,422,429]});
}catch{log({phase:'RUN_CONTROL',result:'BLOCKED',reason:'Execution stopped; inspect the preceding request results before retrying.'});}
finally{
  await cleanup().catch(()=>log({phase:'TEST_CLEANUP',result:'BLOCKED',reason:'Cleanup interrupted; use the recorded TEST record IDs only.'}));
  const covered=new Set(records.map(r=>r.operationId).filter(Boolean));
  const coverage=inventory.map(r=>({method:r.method,path:r.path,operationId:r.operationId,legacyAlias:r.legacyAlias,attempts:records.filter(x=>x.operationId===r.operationId).length,status:r.legacyAlias?'SKIPPED_LEGACY':covered.has(r.operationId)?'REQUESTED':'NOT_YET_REQUESTED'}));
  const report={base,collectionName:'mehta control',tag,role:me.user.role,records,coverage,fixtures:Object.fromEntries(Object.entries(fixtures).map(([k,v])=>[k,typeof v==='object'?{id:v.id,name:v.name??v.title??null}:v])),limits:['Negative guard requests are not successful business-workflow acceptance.','GET 403/404/422 can indicate role, flag or missing context; they are not automatically product bugs.','Owner MFA is unchanged; Owner-only positive checks are not bypassed.','No Make activation, actual email send, legal document issuance, stock movement, payment or Tally posting is authorised by this runner.','TEST cleanup uses archive/cancel/inactivate APIs and retains normal audit history.']};
  fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2));
  const csv=rows=>{const keys=[...new Set(rows.flatMap(r=>Object.keys(r)))];return [keys,...rows.map(r=>keys.map(k=>r[k]??''))].map(row=>row.map(v=>'"'+String(v).replaceAll('"','""')+'"').join(',')).join('\n');};
  fs.writeFileSync(path.join(out,'requests.csv'),csv(records));fs.writeFileSync(path.join(out,'operation-coverage.csv'),csv(coverage));
  await api.dispose();
  console.log(JSON.stringify({output:out,tag,requests:records.length,failures:records.filter(r=>r.result==='FAIL').length,blocked:records.filter(r=>r.result==='BLOCKED').length}));
}
