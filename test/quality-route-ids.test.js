import assert from 'node:assert/strict';
import {test} from 'node:test';
import {adaptRoutes} from '../src/core/http.js';
import {TaskController} from '../src/modules/tasks/task-controller.js';
import {WorkController} from '../src/modules/work/work-controller.js';
import {ExceptionController} from '../src/modules/exceptions/exception-controller.js';
import {OutboundController} from '../src/modules/outbound/outbound-controller.js';
import {tallyVisibilityRoutes} from '../src/tally-visibility-routes.js';

const uuid='00000000-0000-4000-8000-000000000000';
const route=(method,pattern,permission,handler)=>({method,pattern,permission,handler});
const invalid=e=>e.status===422&&e.code==='VALIDATION_FAILED';
const fixtures=[
 ['tasks',()=>new TaskController({tasks:{}}).routes(),'/tasks/:id'],
 ['work',()=>new WorkController({work:{}}).routes(),'/work-items/:id'],
 ['exceptions',()=>new ExceptionController({exceptions:{}}).routes(),'/:id'],
 ['outbound',()=>new OutboundController({outbound:{}}).routes(),'/messages/drafts/:id'],
];
for(const [name,definitions,marker] of fixtures)test(`${name}: malformed path IDs fail before service, JSON parsing or idempotency`,async()=>{
 const defs=definitions().filter(d=>d.path.includes(marker));assert.ok(defs.length);
 const compiled=adaptRoutes(defs,{route,json:()=>assert.fail('Unexpected success'),readJson:()=>assert.fail('Malformed ID must not read a body'),transactions:{run:()=>assert.fail('Must not open transaction')},idempotency:{claim:()=>assert.fail('Must not claim key')}});
 for(const endpoint of compiled)for(const id of ['0','not-an-id',uuid+'extra','',"' OR 1=1 --"]){
  await assert.rejects(()=>endpoint.handler({req:{headers:{}},res:{},url:new URL('http://crm.invalid'+endpoint.pattern.replace(':id',id)),params:{id},user:{id:1}}),invalid,endpoint.pattern);
 }
});
test('valid missing UUIDs still reach the service and retain a 404',async()=>{
 for(const [Controller,key,method,path] of [[TaskController,'tasks','detail','/api/v1/tasks/:id'],[WorkController,'work','timeline','/api/v1/work-items/:id'],[ExceptionController,'exceptions','get','/api/v1/exceptions/:id'],[OutboundController,'outbound','gateStatus','/api/v1/messages/drafts/:id']]){
  let called=false;const service={[method]:async(user,id)=>{assert.equal(id,uuid);called=true;throw Object.assign(new Error('Record not found'),{status:404});}};
  const definition=new Controller({[key]:service}).routes().find(d=>d.path===path);
  const [endpoint]=adaptRoutes([definition],{route,json:()=>assert.fail('Not a success')});
  await assert.rejects(()=>endpoint.handler({req:{headers:{}},url:new URL('http://crm.invalid/'),params:{id:uuid},user:{id:1}}),e=>e.status===404);assert.ok(called);
 }
});
test('both retained-payload aliases and downloads validate IDs without database queries',async()=>{
 const db=new Proxy({},{get:()=>()=>assert.fail('Invalid ID must not query a database')});
 const defs=tallyVisibilityRoutes({db,route,json:()=>assert.fail('Unexpected success'),service:{retainedPayloads:()=>assert.fail('Invalid ID must not reach service')}}).filter(r=>r.pattern.includes('/retained/payloads/:id'));
 assert.equal(defs.length,4);
 for(const def of defs)await assert.rejects(()=>def.handler({url:new URL('http://crm.invalid/?companyId='+uuid),params:{id:'0'},user:{id:1},res:{}}),invalid);
});
test('retained-payload UUIDs preserve company and service ownership checks',async()=>{
 let calls=0;const service={retainedPayloads:async(url,user,id)=>{assert.equal(id,uuid);assert.equal(user.id,23);assert.equal(url.searchParams.get('companyId'),uuid);calls++;throw Object.assign(new Error('Payload not found'),{status:404});}};
 const defs=tallyVisibilityRoutes({db:{},route,json:()=>assert.fail('Unexpected success'),service}).filter(r=>r.pattern.endsWith('/retained/payloads/:id'));
 for(const def of defs)await assert.rejects(()=>def.handler({url:new URL('http://crm.invalid/?companyId='+uuid),params:{id:uuid},user:{id:23},res:{}}),e=>e.status===404);
 assert.equal(calls,2);
});
