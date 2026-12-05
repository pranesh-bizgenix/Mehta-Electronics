// Explicit RDS verification only. Existing harness rolls back all business rows.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {withAuthorizedRdsRollbackVerification} from '../test-support/transaction.js';
import {supportFixture} from '../test-support/support-intake-fixture.js';
import {SupportIntakeService} from '../src/modules/support-intake/service.js';
import {enquiryView} from '../src/db.js';

const tag='ZZTEST_SUPPORT_SALES_'+randomUUID(),checks=[];
const pass=name=>{checks.push(name);console.log('PASS '+name);};
await withAuthorizedRdsRollbackVerification(async db=>{
 const owner=await db.prepare("SELECT id,role FROM users WHERE role='OWNER' AND status='ACTIVE' ORDER BY id DESC LIMIT 1").get();
 const source=await db.prepare('SELECT company_id,credential_id,backup_owner_id,customer_id FROM crm_support_intakes WHERE customer_id IS NOT NULL ORDER BY created_at DESC LIMIT 1').get();
 const salesperson=await db.prepare("SELECT id,role FROM users WHERE role='EXECUTIVE' AND status='ACTIVE' ORDER BY id DESC LIMIT 1").get();
 const item=await db.prepare("SELECT id,part_code,description FROM items WHERE status='ACTIVE' AND NOT is_deleted ORDER BY id LIMIT 1").get();
 assert.ok(owner&&source&&salesperson&&item,'Existing test company, staff, customer and catalogue are required');
 const service=new SupportIntakeService({db,operations:{}}),p=supportFixture('PRODUCT_ENQUIRY',source.company_id);
 p.source.subject=tag;p.request.productCodes=[item.part_code];p.request.quantity='2.000001';
 const backup=await db.prepare("SELECT id FROM users WHERE status='ACTIVE' AND id<>? ORDER BY id LIMIT 1").get(owner.id);
 const principal={kind:'AUTOMATION_SERVICE',scope:'automation.write.intake',companyId:source.company_id,credentialId:source.credential_id,ownerId:owner.id,backupOwnerId:backup.id};
 const receipt=await service.receive(principal,p,p.eventId);let detail=await service.detail(owner,receipt.id,source.company_id);
 assert.equal(detail.payload.request.quantity,'2.000001');pass('Optional extracted quantity survives actual RDS JSON persistence');
 const body={version:detail.version,kind:'ENQUIRY',reason:tag,payload:{assignedTo:salesperson.id,notes:'Rollback-only customer requirement',lines:[{itemId:item.id,description:item.description||item.part_code,quantity:p.request.quantity,targetPrice:null}]}};
 await assert.rejects(service.handoff(owner,receipt.id,source.company_id,body),{status:409});pass('Unreviewed request cannot create a Sales enquiry');
 detail=await service.review(owner,receipt.id,source.company_id,{version:detail.version,reason:tag,category:'PRODUCT_ENQUIRY',customerId:source.customer_id,invoiceId:null,assignedTo:detail.assigned_to,sourceChecked:true,notes:'Reviewed labelled fictional test source'});
 body.version=detail.version;const created=await service.handoff(owner,receipt.id,source.company_id,body);
 const enquiry=await enquiryView(db,created.id);assert.equal(enquiry.source,'SUPPORT:'+receipt.id);assert.equal(enquiry.lines[0].quantity,'2.000001');assert.equal(enquiry.lines[0].item_id,item.id);assert.equal(enquiry.assigned_to,salesperson.id);pass('Canonical enquiry retains source, item, exact quantity and Sales assignee');
 assert.equal((await service.handoff(owner,receipt.id,source.company_id,body)).duplicate,true);assert.equal((await db.prepare('SELECT count(*)::integer AS n FROM enquiries WHERE source=?').get('SUPPORT:'+receipt.id)).n,1);pass('Identical retry creates no duplicate enquiry');
 await assert.rejects(service.handoff(owner,receipt.id,source.company_id,{...body,payload:{...body.payload,notes:'Changed request'}}),{status:409});pass('Changed retry cannot silently replace linked Sales data');
 detail=await service.detail(owner,receipt.id,source.company_id);assert.equal(detail.linked.find(l=>l.kind==='ENQUIRY').id,created.id);pass('Support detail resolves its persisted Sales link');
 const notifications=await db.prepare("SELECT count(*)::integer AS n FROM notifications WHERE user_id=? AND idempotency_key=?").get(salesperson.id,'IN_APP:support-sales:'+receipt.id);assert.equal(notifications.n,1);pass('Exactly one saved in-app Sales notification is created');
 const audit=await db.prepare("SELECT count(*)::integer AS n FROM crm_support_intake_events WHERE intake_id=? AND action='SALES_ENQUIRY_LINKED'").get(receipt.id);assert.equal(audit.n,1);pass('Handoff has one existing Support audit event');
 await service.action(owner,receipt.id,source.company_id,{version:detail.version,reason:tag,action:'CLOSE'});pass('Product enquiry can be marked handled after its Sales handoff without treating the enquiry ID as a warranty case');
},{productionTransactions:true});
console.log(JSON.stringify({verification:'RDS_ROLLBACK',passed:checks.length,tag,retainedBusinessRows:0}));
