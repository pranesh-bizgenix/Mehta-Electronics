import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {withAuthorizedRdsRollbackVerification} from '../test-support/transaction.js';
import {createModules} from '../src/modules/container.js';
import {getConfig} from '../src/config.js';

// Focused database-guard verification, not a live-mail/department acceptance run.
// Source extraction and the final gate-status projection are explicit fixtures;
// draft creation, independent approval, locking, refresh SQL and audit are real.
const tag='ZZTEST_REPLY_LINK_'+randomUUID();let checks=0;
await withAuthorizedRdsRollbackVerification(async db=>{
 const modules=createModules({db,config:getConfig(),outboundMailer:{send(){throw new Error('No email may leave this verifier.');}}});await modules.ready();
 const owner=await db.prepare("SELECT id,role FROM users WHERE role='OWNER' AND status='ACTIVE' ORDER BY id LIMIT 1").get();
 const checker=await db.prepare("SELECT id,role FROM users WHERE role IN ('OWNER','MANAGER') AND status='ACTIVE' AND id<>? ORDER BY id LIMIT 1").get(owner.id);
 const customer=await db.prepare("SELECT c.id FROM customers c WHERE NOT c.is_deleted AND c.status='ACTIVE' AND NOT EXISTS(SELECT 1 FROM manual_response_exceptions m WHERE m.customer_id=c.id AND m.status='ACTIVE') ORDER BY c.id LIMIT 1").get();
 const company=await db.prepare('SELECT id FROM tally_companies ORDER BY id LIMIT 1').get();assert.ok(owner&&checker&&customer&&company);
 const {outbound,replies}=modules.services,quotes=[];
 await modules.transactions.run(owner,tag,async()=>{
  await db.prepare("SELECT set_config('mehta.quotation_write','authorized',true)").get();
  for(let i=0;i<2;i++){
   const quote=await db.prepare("INSERT INTO quotations(quotation_number,customer_id,created_by,updated_by,valid_until) VALUES(?,?,?,?,'2026-12-31') RETURNING id").get(tag+i,customer.id,owner.id,owner.id);quotes.push(quote);
   await db.prepare("INSERT INTO crm_quotation_workflows(quotation_id,policy_revision,place_of_supply,public_snapshot,private_snapshot,created_by) VALUES(?,1,'27',?::text::jsonb,'{}',?)").run(quote.id,JSON.stringify({customerId:customer.id,companyId:company.id,lines:[]}),owner.id);
  }
 });
 const source={emailId:randomUUID(),inReplyTo:null,bank:false,customerId:customer.id,verifiedEmail:true,mailbox:'mailbox@example.test',sender:'customer@example.test',department:'SALES',subject:tag,version:1,row:{quotation_id:quotes[0].id,assigned_to:owner.id},href:'/incoming-requests'};
 replies.source=async()=>source;
 outbound.gateStatus=async(actor,id)=>({draft:await outbound.repository.get(id)});
 const intakeId=randomUUID(),response=await replies.create(owner,{department:'SALES',intakeId,companyId:company.id,phase:'RESPONSE',reason:tag},true);
 let draft=await outbound.repository.get(response.draftId);assert.equal(draft.quotation_id,quotes[0].id);assert.equal(draft.linked_record_version,1);checks++;
 await outbound.approve(checker,draft.id,tag,draft.content_fingerprint);draft=await outbound.repository.get(draft.id);assert.equal(draft.status,'APPROVED');const originalApproval=draft.approval_request_id;checks++;
 source.row.quotation_id=quotes[1].id;source.version=2;
 await replies.refresh(owner,draft.id,tag);const refreshed=await outbound.repository.get(draft.id);
 assert.equal(refreshed.quotation_id,quotes[1].id);assert.equal(refreshed.status,'DRAFT');assert.equal(refreshed.approval_request_id,null);assert.equal(refreshed.body_text,draft.body_text);assert.notEqual(refreshed.content_fingerprint,draft.content_fingerprint);checks++;
 assert.equal((await db.prepare('SELECT id FROM approval_requests WHERE id=?').get(originalApproval)).id,originalApproval);assert.equal((await replies.context(draft.id)).source_version,2);checks++;
 await assert.rejects(()=>outbound.approve(checker,draft.id,tag,draft.content_fingerprint),e=>e.code==='STALE_DRAFT');checks++;
 await outbound.approve(checker,draft.id,tag,refreshed.content_fingerprint);
 await modules.transactions.run(owner,tag,async()=>{await db.prepare("SELECT set_config('mehta.quotation_write','authorized',true)").get();await db.prepare('UPDATE crm_quotation_workflows SET version=version+1 WHERE quotation_id=?').run(quotes[1].id);});
 await replies.refresh(owner,draft.id,tag);const revised=await outbound.repository.get(draft.id);assert.equal(revised.linked_record_version,2);assert.notEqual(revised.content_fingerprint,refreshed.content_fingerprint);await assert.rejects(()=>outbound.approve(checker,draft.id,tag,refreshed.content_fingerprint),e=>e.code==='STALE_DRAFT');checks++;
 const ack=await replies.create(owner,{department:'SALES',intakeId,companyId:company.id,phase:'ACKNOWLEDGEMENT',reason:tag},true);assert.equal((await outbound.repository.get(ack.draftId)).quotation_id,null);checks++;
 const item=await db.prepare("SELECT i.id,i.uom FROM items i WHERE NOT i.is_deleted AND i.status='ACTIVE' AND NOT EXISTS(SELECT 1 FROM manual_response_exceptions m WHERE m.item_id=i.id AND m.status='ACTIVE') ORDER BY i.id LIMIT 1").get();assert.ok(item);
 await modules.transactions.run(owner,tag,async()=>{
  await db.prepare("SELECT set_config('mehta.quotation_write','authorized',true)").get();
  await db.prepare('INSERT INTO quotation_lines(quotation_id,item_id,description,uom,quantity,unit_price,discount_percent,tax_percent,position) VALUES(?,?,?,?,1,1,0,0,0)').run(quotes[1].id,item.id,tag,item.uom);
  await db.prepare('INSERT INTO manual_response_exceptions(item_id,reason,created_by) VALUES(?,?,?)').run(item.id,tag,owner.id);
 });
 assert.deepEqual(await replies.itemIds(ack.draftId),[item.id]);checks++;
 const gates=await outbound.evaluate(await outbound.repository.get(ack.draftId)),manual=gates.results.find(r=>r.gate==='MANUAL_RESPONSE_LIST');assert.equal(manual.passed,false);assert.ok(manual.message.includes(tag));checks++;
 console.log('PASS Real database approval guard accepts atomic refresh only after the previous approval is cleared.');
 console.log('PASS Receipt-only drafts still use the source quotation products for manual-response restrictions.');
 console.log('PASS Changed source or quotation revisions change the approval fingerprint and reject stale approvals.');
},{productionTransactions:true});
console.log(JSON.stringify({mode:'RDS_GUARDED_LINK_REFRESH_ONLY',passed:true,checks,retainedFixtures:0,emailsSent:0,tallyWrites:0}));
