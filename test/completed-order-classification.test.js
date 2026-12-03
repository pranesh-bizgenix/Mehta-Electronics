import test from 'node:test';
import assert from 'node:assert/strict';
import {completionWindow,completedOrderHistory} from '../src/modules/customers/completed-orders.js';
import {classifyHistory,validateCommercial} from '../src/modules/customers/domain.js';
import {CustomerManagementService} from '../src/modules/customers/service.js';
import {CustomerManagementController} from '../src/modules/customers/controller.js';

const companyId='00000000-0000-4000-8000-000000000001';
const policy={basis:'COMPLETED_ORDER',statuses:['DELIVERED'],periodDays:null,existingMinimum:1,potentialBelow:null};
test('Completed-order policy is explicit and cannot count incomplete or cancelled orders',()=>{
 assert.deepEqual(validateCommercial({classification:policy}).classification,policy);
 for(const statuses of [['DRAFT'],['APPROVED'],['CANCELLED'],['DELIVERED','DELIVERED']])assert.throws(()=>validateCommercial({classification:{...policy,statuses}}),{status:422});
 for(const value of [{periodDays:undefined},{existingMinimum:6},{potentialBelow:6}])assert.throws(()=>validateCommercial({classification:{...policy,...value}}),{status:422});
});
for(const n of [0,1,4,5,6,100])test(`Completed-order boundary: ${n} verified orders`,()=>{
 const result=classifyHistory(n,policy);
 assert.equal(result.tier,n===0?null:n<5?'EARLY_BIRD':'ELITE');assert.equal(result.classification,n===0?'NEW':'EXISTING');
});
test('Lookback uses inclusive India calendar dates across leap day and year boundary',()=>{
 assert.equal(completionWindow(1,new Date('2026-12-01T18:30:00Z')).from,'2026-12-02');
 assert.equal(completionWindow(2,new Date('2024-03-01T00:00:00Z')).from,'2024-02-29');
 assert.equal(completionWindow(2,new Date('2026-01-01T00:00:00Z')).from,'2025-12-31');
 assert.equal(completionWindow(null,new Date('2026-12-02T07:00:00Z')).from,null);
 for(const value of [undefined,0,-1,1.5,36501])assert.throws(()=>completionWindow(value));
 assert.throws(()=>completionWindow(1,new Date('bad')));
});
test('Missing company or delivery evidence cannot silently award a tier',async()=>{
 for(const summary of [{count:5,unscoped:1,missing:0},{count:5,unscoped:0,missing:1}]){
  const db={prepare:()=>({get:async()=>summary})};
  const result=await completedOrderHistory(db,{companyId,customerIds:[1],periodDays:null});
  assert.equal(result.count,null);assert.equal(result.verifiedCount,5);assert.notEqual(result.state,'EVALUATED');
 }
});
test('Evidence links are permission guarded and never mutate customer commercial controls',async()=>{
 const service=new CustomerManagementService({db:{prepare(){throw new Error('No database access before permission check');}}});
 await assert.rejects(()=>service.completionHistory({id:1,role:'STORE_STAFF'},1,companyId,1),{status:403});
 const route=new CustomerManagementController(service).routes().find(r=>r.path.endsWith('/classification/orders'));
 assert.equal(route.method,'GET');assert.equal(route.permission,'orders.read');
});
test('History pagination and identity reject invalid input before querying',async()=>{
 const db={prepare(){throw new Error('Invalid input must not reach SQL');}};
 for(const patch of [{companyId:'bad'},{customerIds:[]},{customerIds:[0]},{page:0},{page:100001}])await assert.rejects(()=>completedOrderHistory(db,{companyId,customerIds:[1],periodDays:null,...patch}),{status:422});
});
test('Evidence pagination includes review links without counting those records as completed',async()=>{
 const db={prepare:()=>({get:async()=>({count:5,unscoped:1,missing:2}),all:async()=>[{id:7,customer_id:1,order_number:'SAMPLE review',completed_at:null,evidence_state:'DELIVERY_EVENT_REQUIRED'}]})};
 const result=await completedOrderHistory(db,{companyId,customerIds:[1],periodDays:null,includeRecords:true});
 assert.equal(result.count,null);assert.equal(result.verifiedCount,5);assert.equal(result.pagination.total,8);assert.equal(result.records[0].href,'/orders?open=7');assert.equal(result.records[0].evidence_state,'DELIVERY_EVENT_REQUIRED');
});
