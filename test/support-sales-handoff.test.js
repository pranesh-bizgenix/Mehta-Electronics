import test from 'node:test';
import assert from 'node:assert/strict';
import {SupportIntakeService} from '../src/modules/support-intake/service.js';
import {validateSupportPayload} from '../src/modules/support-intake/contract.js';
import {supportFixture} from '../test-support/support-intake-fixture.js';
import {supportCasePrefill,supportSalesPrefill} from '../apps/web/features/support-intake/prefill.ts';
import {proposeOperationsItems} from '../src/modules/operations-intake/prefill.js';

test('Old Support payloads remain valid; exact optional quantities are accepted without coercion',()=>{
 const p=supportFixture();assert.doesNotThrow(()=>validateSupportPayload(p));
 for(const quantity of ['2','0.000001','99999999999999.999999']){p.request.quantity=quantity;assert.equal(validateSupportPayload(p).request.quantity,quantity);}
 for(const quantity of [2,'0','0.000000','-1','1e3','1.1234567','[quantity]']){p.request.quantity=quantity;assert.throws(()=>validateSupportPayload(p),{status:422});}
});
test('Return quantity follows one unambiguous product, never an arbitrary line of a multi-product request',()=>{
 const payload=supportFixture('PRODUCT_SUPPORT');payload.request.productCodes=['PART-A'];payload.request.quantity='2.000001';
 const d={payload};assert.equal(supportCasePrefill(d,'RETURN').quantity,'2.000001');payload.request.productCodes.push('PART-B');assert.equal(supportCasePrefill(d,'RETURN').quantity,undefined);
});
test('Sales handoff retains descriptions and exact quantities without treating list prices as customer offers',()=>{
 const payload=supportFixture();payload.request.quantity='2.000001';payload.request.productCodes=['PART-A'];payload.products=[{itemId:8,partCode:'PART-A',description:'Source terminal',listPrice:'900'}];
 const before=JSON.stringify(payload),p=supportSalesPrefill({payload});assert.deepEqual(p.lines,[{itemId:8,description:'Source terminal',quantity:'2.000001',targetPrice:null}]);assert.equal(JSON.stringify(payload),before);
 payload.request.productCodes.push('PART-B');assert.ok(supportSalesPrefill({payload}).lines.every(l=>l.quantity===''));
});
test('Unmatched Sales source descriptions survive without fabricating quantity or a catalogue identity',()=>{
 const payload=supportFixture();payload.intent.summary='Please suggest a terminal for our panel';
 assert.deepEqual(supportSalesPrefill({payload}).lines,[{itemId:null,description:payload.intent.summary,quantity:'',targetPrice:null}]);
});
test('Name-only product requests retain the extracted name instead of replacing it with a generic placeholder',()=>{
 const payload=supportFixture();payload.request.productNames=['Terminal for panel'];payload.products=[{itemId:null,partCode:null,description:null,requestedName:'Terminal for panel'}];
 assert.equal(supportSalesPrefill({payload}).lines[0].description,'Terminal for panel');
});
test('Operations template unit is not proposed as a verified unit; exact catalogue fallback stays available',()=>{
 const line={lineId:'1',productCode:'PART-A',quantity:null,uom:'[unit]'};
 assert.deepEqual(proposeOperationsItems([line],[]),[{lineId:'1',quantity:'',uom:''}]);
 assert.deepEqual(proposeOperationsItems([line],[{id:8,part_code:'PART-A',uom:'Nos'}]),[{lineId:'1',itemId:8,quantity:'',uom:'Nos'}]);assert.equal(line.uom,'[unit]');
});

function harness(){
 const row={id:'source',company_id:'company',version:2,status:'REVIEWED',category:'PRODUCT_ENQUIRY',customer_id:19,source:{subject:'Source enquiry',sender:'test@example.test'},resolutions:{sourceChecked:true},linked_records:{}};
 const created=[],events=[],notifications=[];const db={prepare:()=>({get:async()=>undefined})};
 const service=new SupportIntakeService({db,operations:{},createSalesEnquiry:async(_db,body)=>{created.push(body);return {id:90};}});
 service.write=async(_actor,_reason,fn)=>fn();service.row=async()=>row;
 service.one=async(sql,...args)=>{if(sql.startsWith('SELECT id,role FROM users'))return {id:49,role:'EXECUTIVE'};if(sql.startsWith('UPDATE crm_support_intakes')){row.linked_records=JSON.parse(args[0]);row.resolutions=JSON.parse(args[1]);row.status='LINKED';row.version++;return row;}throw Error('Unexpected SQL');};
 service.log=async(...args)=>events.push(args);service.notifications.notify=async(...args)=>notifications.push(args);
 const body={version:2,reason:'TEST reviewed source handoff',kind:'ENQUIRY',payload:{assignedTo:49,notes:'Customer requires terminals',lines:[{itemId:null,description:'Terminal from customer email',quantity:'2.000001',targetPrice:null}]}};
 return {service,row,body,created,events,notifications};
}
test('Support handoff creates one canonical enquiry, retains source identity and notifies its Sales owner',async()=>{
 const h=harness(),actor={id:47,role:'OWNER'};const result=await h.service.handoff(actor,'source','company',h.body);
 assert.equal(result.id,90);assert.equal(h.created[0].source,'SUPPORT:source');assert.equal(h.created[0].lines[0].quantity,'2.000001');assert.equal(h.row.linked_records.ENQUIRY,90);assert.equal(h.events[0][2],'SALES_ENQUIRY_LINKED');assert.equal(h.notifications[0][0],49);
 assert.equal((await h.service.handoff(actor,'source','company',h.body)).duplicate,true);assert.equal(h.created.length,1);assert.equal(h.notifications.length,1);
 await assert.rejects(h.service.handoff(actor,'source','company',{...h.body,payload:{...h.body.payload,notes:'Changed commercial request'}}),{status:409});
});
for(const state of ['NEEDS_REVIEW','REJECTED','CLOSED'])test('Sales handoff cannot skip source review or reopen '+state,async()=>{
 const h=harness();h.row.status=state;await assert.rejects(h.service.handoff({id:47,role:'OWNER'},'source','company',h.body),{status:409});assert.equal(h.created.length,0);
});
test('Sales permission and original customer/source checks are enforced before creation',async()=>{
 const h=harness();await assert.rejects(h.service.handoff({id:70,role:'STORE_STAFF'},'source','company',h.body),{status:403});
 h.row.resolutions.sourceChecked=false;await assert.rejects(h.service.handoff({id:47,role:'OWNER'},'source','company',h.body),{status:409});assert.equal(h.created.length,0);
});
test('A Support complaint cannot be silently reclassified into a Sales handoff',async()=>{
 const h=harness();h.row.category='PRODUCT_SUPPORT';await assert.rejects(h.service.handoff({id:47,role:'OWNER'},'source','company',h.body),{status:409});assert.equal(h.created.length,0);
});
