import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {withAuthorizedRdsRollbackVerification} from '../test-support/transaction.js';
import {TransactionRunner} from '../src/core/runtime.js';
import {completedOrderHistory} from '../src/modules/customers/completed-orders.js';
import {CustomerManagementService} from '../src/modules/customers/service.js';
import {SalesIntakeService} from '../src/modules/sales-intake/service.js';

// Raw order/shipment/event fixtures prove the counter's database semantics only.
// This does not simulate commercial approval, physical delivery or live Tally.
// The existing exact-target harness unconditionally rolls back every fixture.
const tag='ZZTEST_COMPLETED_'+randomUUID(),now=new Date('2026-12-02T12:00:00Z');
const policy={basis:'COMPLETED_ORDER',statuses:['DELIVERED'],periodDays:null,existingMinimum:1,potentialBelow:null};
let checks=0;
await withAuthorizedRdsRollbackVerification(async db=>{
 const owner=await db.prepare("SELECT id,role FROM users WHERE role='OWNER' AND status='ACTIVE' ORDER BY id LIMIT 1").get();assert.ok(owner);
 const company=await db.prepare('SELECT id FROM tally_companies ORDER BY id LIMIT 1').get();assert.ok(company);
 const tx=new TransactionRunner(db),customers=[];let number=0;
 const write=fn=>tx.run(owner,tag,async()=>{await db.prepare("SELECT set_config('mehta.order_write','authorized',true)").get();return fn();});
 await write(async()=>{
  for(let i=0;i<2;i++)customers.push(await db.prepare('INSERT INTO customers(name,normalized_name,created_by,updated_by) VALUES(?,?,?,?) RETURNING id').get(tag+i,(tag+i).toLowerCase(),owner.id,owner.id));
 });
 const customer=customers[0],history=(options={})=>completedOrderHistory(db,{customerIds:[customer.id],companyId:company.id,periodDays:null,now,...options});
 const fixture=async({companyId=company.id,status='DELIVERED',legacyStatus='COMPLETED',proof=true,shipmentStatus='DELIVERED',date='2026-12-02T05:00:00Z',duplicate=false,deleted=false}={})=>write(async()=>{
  const reference=tag+'-'+(++number);
  const order=await db.prepare('INSERT INTO sales_orders(order_number,customer_id,status,created_by,updated_by,is_deleted) VALUES(?,?,?,?,?,?) RETURNING id').get(reference,customer.id,legacyStatus,owner.id,owner.id,deleted);
  await db.prepare("INSERT INTO crm_order_workflows(sales_order_id,customer_id,po_key,public_snapshot,private_snapshot,created_by,status) VALUES(?,?,?,?::text::jsonb,'{}',?,?)").run(order.id,customer.id,reference,JSON.stringify({companyId}),owner.id,status);
  await db.prepare('INSERT INTO crm_shipments(sales_order_id,vehicle_number,lr_number,transporter,created_by,status) VALUES(?,?,?,?,?,?)').run(order.id,tag,reference,tag,owner.id,shipmentStatus);
  if(proof)for(let i=0;i<(duplicate?2:1);i++)await db.prepare("INSERT INTO crm_order_events(sales_order_id,version,action,reason,created_by,created_at) VALUES(?,1,'DELIVERED',?,?,?::timestamptz)").run(order.id,tag,owner.id,date);
  return order.id;
 });
 const check=async(name,fn)=>{await fn();checks++;console.log('PASS',name);};
 await check('Empty customer has zero qualifying completions',async()=>assert.equal((await history()).count,0));
 for(let n=1;n<=6;n++){
  await fixture({duplicate:n===5});
  await check(n+' completed orders counted once, including repeated delivery events',async()=>assert.equal((await history()).count,n));
 }
 const service=new CustomerManagementService({db,clock:{now:()=>now}});
 let configured=await service.savePolicy(owner,customer.id,company.id,{version:(await service.repository.policy(company.id)).version,value:{classification:policy},reason:tag});
 await check('Customer profile and Sales intake share the completed-order Elite evaluation',async()=>{
  const evaluation=await service.classification(owner,customer.id,company.id);assert.equal(evaluation.tier,'ELITE');assert.equal(evaluation.count,6);
  const intake=new SalesIntakeService({db,clock:{now:()=>now}}),result=await intake.completedTier({company_id:company.id},customer.id);assert.equal(result.tier,'ELITE');assert.equal(result.count,6);
 });
 await fixture({status:'APPROVED',legacyStatus:'CONFIRMED'});await fixture({status:'PARTIALLY_DISPATCHED',legacyStatus:'CONFIRMED'});await fixture({status:'CANCELLED',legacyStatus:'CANCELLED'});await fixture({deleted:true});await fixture({companyId:randomUUID()});
 await check('Draft/partial/cancelled/soft-deleted and other-company orders cannot inflate completion count',async()=>assert.equal((await history()).count,6));
 await fixture({date:'2026-01-01T05:00:00Z'});
 await check('Lookback is based on delivery evidence rather than order creation time',async()=>{assert.equal((await history()).count,7);assert.equal((await history({periodDays:1})).count,6);});
 await check('Paginated source links disclose only this customer and company',async()=>{
  const r=await service.completionHistory(owner,customer.id,company.id,1);assert.equal(r.records.length,7);assert.equal(new Set(r.records.map(x=>x.id)).size,7);assert.ok(r.records.every(x=>x.customer_id===customer.id&&x.href==='/orders?open='+x.id));
  await assert.rejects(()=>service.completionHistory({id:owner.id,role:'STORE_STAFF'},customer.id,company.id,1),{status:403});
 });
 await fixture({proof:false});
 await check('A delivered status without its recorded completion event blocks a definitive tier',async()=>{const r=await history();assert.equal(r.count,null);assert.equal(r.missingCompletionEvidence,1);assert.equal((await service.classification(owner,customer.id,company.id)).tier,null);});
 await fixture({shipmentStatus:'DISPATCHED'});
 await check('A remaining undelivered shipment invalidates a claimed completion',async()=>assert.equal((await history()).missingCompletionEvidence,2));
 await fixture({date:'2027-01-01T00:00:00Z'});
 await check('Future completion timestamps never count as verified deliveries',async()=>assert.equal((await history()).missingCompletionEvidence,3));
 await fixture({companyId:null});
 await check('An unscoped completed order requires company review instead of guessing',async()=>assert.equal((await history()).state,'COMPANY_SCOPE_REVIEW_REQUIRED'));
 await check('Missing evidence and company scope expose the exact source order for correction',async()=>{const r=await service.completionHistory(owner,customer.id,company.id,1);assert.equal(r.pagination.total,11);assert.equal(r.records.filter(x=>x.evidence_state==='COUNTED').length,7);assert.ok(r.records.some(x=>x.evidence_state==='DELIVERY_EVENT_REQUIRED'));assert.ok(r.records.some(x=>x.evidence_state==='COMPANY_SCOPE_REQUIRED'));});
 await check('Existing PO classification remains available and no new default is adopted',async()=>{
  configured=await service.savePolicy(owner,customer.id,company.id,{version:configured.version,value:{classification:{...policy,basis:'PO',statuses:['ACTIVE']}},reason:tag});
  assert.equal((await service.completionHistory(owner,customer.id,company.id,1)).state,'NOT_CONFIGURED');
  assert.equal(await new SalesIntakeService({db}).completedTier({company_id:company.id},customer.id),null);
 });
},{productionTransactions:true});
console.log(JSON.stringify({mode:'RDS_ROLLBACK_ONLY_SOURCE_FIXTURES',checks,passed:true,retainedFixtures:0,emailsSent:0,tallyWrites:0}));
