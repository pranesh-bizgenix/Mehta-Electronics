import fs from 'node:fs';
import assert from 'node:assert/strict';
import {withAuthorizedRdsRollbackVerification} from '../test-support/transaction.js';
import {salesIntakeFixture} from '../test-support/sales-intake-fixture.js';
import {installPermissionProvider} from '../src/rbac.js';
import {customerCommercialContext,resolveCustomerPricing} from '../src/modules/customers/commercial.js';

// Explicit RDS opt-in and the existing outer rollback are mandatory. No Make
// scenario, live company policy, connector, migration or deployment is changed.
const args=process.argv.slice(2);
if(args.some(arg=>arg!=='--pricing-smoke'))throw new Error('Only --pricing-smoke is supported.');
const pricingSmoke=args.includes('--pricing-smoke');
const report={startedAt:new Date().toISOString(),scope:pricingSmoke?'Customer contract intake handoff':'Full sales intake review',checks:[],cleanup:'NOT_STARTED'};
let tag,company;
const check=async(name,fn)=>{await fn();report.checks.push({name,status:'PASS'});console.log('PASS',name);};
try{
 await withAuthorizedRdsRollbackVerification(async db=>{
  const f=await salesIntakeFixture(db,{progress:(message,meta)=>{if(meta?.tag){tag=meta.tag;company=meta.company;}console.log(message);}}),service=f.services.intake,{owner,store}=f.users;
  if(!pricingSmoke){
  const p=f.payload('review');delete p.header.poDate;p.items[0].unitPrice=null;
  const received=await service.receive(f.principal,p);
  let detail=await service.detail(owner,received.id,f.company);
  const original=JSON.stringify(detail.original_payload);
  await check('Missing PO date and price remain in review without a quotation',async()=>{assert.equal(detail.status,'NEEDS_REVIEW');assert.equal(detail.quotation_id,null);assert.ok(detail.blockers.includes('MISSING:header.poDate'));});
  await check('Unauthorised staff cannot save corrections',()=>assert.rejects(()=>service.resolve(store,detail.id,f.company,{version:detail.version,reason:f.tag+' unauthorised',resolutions:{}}),{status:403}));
  const oldVersion=detail.version;
  await check('First correction persists separately and retains unresolved checks',async()=>{
   detail=await service.resolve(owner,detail.id,f.company,{version:detail.version,reason:f.tag+' confirm original PO date',resolutions:{header:{poDate:'2026-11-23',contactPerson:'ZZTEST confirmed contact'}}});
   assert.equal(detail.resolutions.header.contactPerson,'ZZTEST confirmed contact');assert.equal(detail.quotation_id,null);assert.equal(detail.status,'NEEDS_REVIEW');assert.equal(JSON.stringify(detail.original_payload),original);
  });
  await check('Stale correction is refused without overwriting saved fields',()=>assert.rejects(()=>service.resolve(owner,detail.id,f.company,{version:oldVersion,reason:f.tag+' stale request',resolutions:{header:{contactPerson:'ZZTEST stale'}}}),{status:409}));
  await check('Follow-up header correction preserves earlier fields',async()=>{
   detail=await service.resolve(owner,detail.id,f.company,{version:detail.version,reason:f.tag+' verify customer phone',resolutions:{header:{phone:'12345'}}});
   assert.equal(detail.resolutions.header.contactPerson,'ZZTEST confirmed contact');assert.equal(detail.resolutions.header.poDate,'2026-11-23');assert.equal(detail.resolutions.header.phone,'12345');
  });
  await check('Correct price creates one eligible draft and warehouse request',async()=>{
   const items=structuredClone(detail.normalized.items);items[0].unitPrice='100';
   detail=await service.resolve(owner,detail.id,f.company,{version:detail.version,reason:f.tag+' price verified from original',resolutions:{items}});
   assert.equal(detail.status,'PREPARED',JSON.stringify(detail.blockers));assert.ok(detail.quotation_id);assert.ok(detail.customer_po_id);assert.equal(JSON.stringify(detail.original_payload),original);
   const availability=await f.services.availability.forQuote(owner,detail.quotation_id);assert.equal(availability.status,'REQUESTED');
  });
  const quoteId=detail.quotation_id;
  await check('Refresh reuses the linked quotation and never auto-approves it',async()=>{
   detail=await service.resolve(owner,detail.id,f.company,{version:detail.version,reason:f.tag+' refresh existing checks',resolutions:{}});
   assert.equal(detail.quotation_id,quoteId);
   const quote=await db.prepare('SELECT status FROM crm_quotation_workflows WHERE quotation_id=?').get(quoteId);assert.equal(quote.status,'DRAFT');
   const count=await db.prepare('SELECT count(*)::integer AS n FROM crm_quotation_workflows WHERE quotation_id=?').get(quoteId);assert.equal(count.n,1);
  });
  await check('An existing quotation cannot be silently changed through intake',()=>assert.rejects(()=>service.resolve(owner,detail.id,f.company,{version:detail.version,reason:f.tag+' prohibited rewrite',resolutions:{header:{phone:'98765'}}}),{status:409}));
  await check('Review events retain reason and field names without source contents in audit metadata',async()=>{
   const events=await db.prepare("SELECT detail FROM crm_sales_intake_events WHERE intake_id=? AND action='REVIEWED'").all(detail.id);
   assert.equal(events.length,4);assert.ok(events.some(e=>e.detail.correctedFields.includes('header')));
   const audits=await db.prepare("SELECT new_value FROM audit_logs WHERE entity='SALES_INTAKE' AND record_id=? AND action='REVIEWED'").all(detail.id);
   assert.ok(audits.length>=4);assert.equal(JSON.stringify(audits).includes('ZZTEST confirmed contact'),false);
  });
  await check('Source extraction warnings block a draft until an authorised evidenced review',async()=>{
   const payload=f.payload('source-warning');payload.reviewIssues=['ZZTEST verify unclear source discount'];
   const receipt=await service.receive(f.principal,payload);let record=await service.detail(owner,receipt.id,f.company);
   assert.equal(record.quotation_id,null);assert.ok(record.blockers.includes('SOURCE_REVIEW:0'));
   record=await service.resolve(owner,record.id,f.company,{version:record.version,reason:f.tag+' verify source and reviewed discount',resolutions:{reviewedSourceIssues:[0]}});
   assert.ok(record.quotation_id,JSON.stringify(record.blockers));assert.equal(record.normalized.reviewIssues[0],payload.reviewIssues[0]);
  });
  await check('Unmatched customer requests go to the explicitly configured fallback salesperson',async()=>{
   const old=await service.settings(owner,f.company);await service.savePolicy(owner,f.company,{version:old.version,value:{...old.value,assignment:{mode:'CUSTOMER_OWNER',fallbackUserId:f.users.sales.id}},reason:f.tag+' explicit fallback test'});
   const payload=f.payload('fallback');delete payload.header.customerId;delete payload.header.gstin;
   const receipt=await service.receive(f.principal,payload),record=await service.detail(owner,receipt.id,f.company);
   assert.equal(record.assigned_to,f.users.sales.id);assert.equal(record.status,'NEEDS_REVIEW');assert.equal(record.quotation_id,null);
  });
  }
  await check('Reviewed customer contract price keeps its source through intake and the persisted quotation',async()=>{
   const reason=f.tag+' rollback customer contract handoff',quantity='1',unitPrice='90.123456',today=new Date().toISOString().slice(0,10);
   console.log('Checking customer contract controls');
   await f.modules.services.operations.controls(owner,f.customer.id,{classification:'EXISTING',pricingClass:'RATE_CONTRACT',creditExempt:false,version:0,reason});
   console.log('Creating rollback-only customer contract');
   const contract=await f.modules.services.contracts.create(owner,f.customer.id,{itemId:f.items[0].id,quantity,unitPrice,validFrom:today,validTo:today,reason});
   console.log('Reviewing rollback-only customer contract');
   await f.modules.services.contracts.decide(f.users.reviewer,contract.id,{decision:'APPROVED',reason});
   console.log('Resolving customer contract preview');
   const preview=await resolveCustomerPricing(db,f.customer.id,f.company,{itemId:f.items[0].id,quantity});
   assert.equal(preview.unitPrice,unitPrice);assert.equal(preview.source.contractId,contract.id);
   const payload=f.payload('contract-handoff','QUOTATION_REQUEST');payload.items[0].unitPrice=null;payload.items[0].taxableAmount=null;
   const receipt=await service.receive(f.principal,payload);let record=await service.detail(owner,receipt.id,f.company);
   const customerPricing={fingerprint:preview.fingerprint,pricingClass:preview.context.pricingClass,policyVersion:preview.context.policyVersion,state:preview.state};
   const items=record.normalized.items.map(l=>({...l,unitPrice,discount:{kind:'PERCENT',value:'0'},customerPricing}));
   record=await service.resolve(owner,record.id,f.company,{version:record.version,reason,resolutions:{items}});
   assert.ok(record.quotation_id,JSON.stringify(record.blockers));
   assert.deepEqual(record.resolutions.items[0].customerPricing,customerPricing);
   const quote=await db.prepare('SELECT status,public_snapshot FROM crm_quotation_workflows WHERE quotation_id=?').get(record.quotation_id);
   assert.equal(quote.status,'DRAFT');assert.equal(quote.public_snapshot.lines[0].customerPricing.fingerprint,preview.fingerprint);
   assert.equal(quote.public_snapshot.lines[0].unitPrice,unitPrice);assert.equal(quote.public_snapshot.lines[0].rateContractId,contract.id);
   assert.equal(quote.public_snapshot.lines[0].sourceLineId,items[0].lineId);
   assert.equal(record.original_payload.items[0].unitPrice,null);
   assert.equal((await customerCommercialContext(db,f.customer.id,f.company)).pricingClass,'RATE_CONTRACT');
  });
 },{productionTransactions:true});
 report.cleanup='OUTER_TRANSACTION_ROLLED_BACK';
}catch(error){report.error=error.message;report.status='FAIL';report.cleanup='OUTER_TRANSACTION_ROLLED_BACK';console.error(error.message);process.exitCode=1;}
finally{
 installPermissionProvider(null);
 if(tag&&company)try{await withAuthorizedRdsRollbackVerification(async db=>{const counts=await db.prepare('SELECT (SELECT count(*)::integer FROM users WHERE name LIKE ?) AS users,(SELECT count(*)::integer FROM crm_sales_intakes WHERE company_id=?) AS intakes,(SELECT count(*)::integer FROM tally_companies WHERE id=?) AS companies').get(tag+'%',company,company);assert.deepEqual(counts,{users:0,intakes:0,companies:0});report.cleanup='ROLLBACK_VERIFIED';});}catch(e){report.status='FAIL';report.cleanup='VERIFICATION_FAILED';report.cleanupError=e.message;process.exitCode=1;}
 report.status??='PASS';report.finishedAt=new Date().toISOString();fs.mkdirSync('verification-output/sales-intake/review',{recursive:true});fs.writeFileSync('verification-output/sales-intake/review/database.json',JSON.stringify(report,null,2));
}
