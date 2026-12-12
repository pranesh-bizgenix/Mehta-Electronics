import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {withAuthorizedRdsRollbackVerification} from '../test-support/transaction.js';
import {createModules} from '../src/modules/container.js';import {getConfig} from '../src/config.js';import {writeAudit} from '../src/db.js';
const tag='ZZTEST_PO_CORRECTION_'+randomUUID(),reason=tag+' captured delivery and rollback',hold=setInterval(()=>{},1000);let checks=0,calls=0;
const pass=text=>{checks++;console.log('PASS',text);};
try{await withAuthorizedRdsRollbackVerification(async db=>{
 const modules=createModules({db,config:getConfig(),outboundMailer:{name:'CAPTURE_ONLY',send:async mail=>{assert.deepEqual(mail.to,['customer@example.test']);assert.ok(mail.inReplyTo?.endsWith('@example.test>'));calls++;return {messageId:'<'+tag+'@example.test>'};}}});await modules.ready();
 const {outbound,replies,automation}=modules.services,owner=await db.prepare("SELECT id,role FROM users WHERE role='OWNER' AND status='ACTIVE' ORDER BY id LIMIT 1").get();assert.ok(owner);
 const credential=await db.prepare("SELECT c.id,x.company_id FROM automation_service_credentials c JOIN automation_service_companies x ON x.credential_id=c.id ORDER BY c.created_at LIMIT 1").get();assert.ok(credential);
 let checker,customer,quoteId,orderId;const emailId=randomUUID(),intakeId=randomUUID(),line={itemId:null,partCode:tag,description:'ZZTEST correction component',uom:'NOS',quantity:'2',unitPrice:'100',discountPercent:'0',taxPercent:'18'};
 const quote={companyId:credential.company_id,quotation_number:tag+'_Q',version:3,total:'236.00',sellerState:'33',placeOfSupply:'33',lines:[line]};
 let snapshot={companyId:credential.company_id,poNumber:tag+'_PO',poTotal:'357.54',sellerState:'33',placeOfSupply:'33',lines:[{...line,quantity:'3',unitPrice:'101'}]};
 await modules.transactions.run(owner,reason,async()=>{
  checker=await db.prepare("INSERT INTO users(name,email,role,password_hash,must_change_password) VALUES(?,?,'OWNER','not-a-login',0) RETURNING id,role").get(tag,tag+'@example.test');
  customer=await db.prepare('INSERT INTO customers(name,normalized_name,created_by,updated_by) VALUES(?,?,?,?) RETURNING id').get(tag,tag.toLowerCase(),owner.id,owner.id);
  await db.prepare('INSERT INTO customer_contacts(customer_id,name,email) VALUES(?,?,?)').run(customer.id,tag,'customer@example.test');
  await db.prepare("INSERT INTO crm_customer_onboarding(customer_id,status,submitted_by,decided_by,decided_at,decision_reason,created_by,updated_by) VALUES(?,'APPROVED',?,?,now(),?,?,?)").all(customer.id,owner.id,checker.id,reason,owner.id,checker.id);
  const account=await db.prepare("INSERT INTO email_accounts(provider,mailbox_address,status,created_by) VALUES('ROLLBACK_TEST','mailbox@example.test','DISABLED',?) RETURNING id").get(owner.id);
  await db.prepare("INSERT INTO email_messages(id,email_account_id,provider_message_id,direction,sender_address,parsed_headers,status) VALUES(?,?,?,'INBOUND','customer@example.test',?::text::jsonb,'RECEIVED')").all(emailId,account.id,tag,JSON.stringify({subject:tag,'Message-ID':'<'+emailId+'@example.test>'}));
  await db.prepare("SELECT set_config('mehta.quotation_write','authorized',true),set_config('mehta.order_write','authorized',true),set_config('mehta.sales_intake_write','authorized',true)").get();
  quoteId=(await db.prepare('INSERT INTO quotations(quotation_number,customer_id,valid_until,created_by,updated_by) VALUES(?,?,?,?,?) RETURNING id').get(quote.quotation_number,customer.id,'2026-12-31',owner.id,owner.id)).id;
  await db.prepare("INSERT INTO crm_quotation_workflows(quotation_id,version,policy_revision,place_of_supply,public_snapshot,private_snapshot,created_by,status) VALUES(?,3,1,'33',?::text::jsonb,'{}',?,'APPROVED')").run(quoteId,JSON.stringify(quote),owner.id);
  snapshot={...snapshot,quotationId:quoteId,customerId:customer.id};
  orderId=(await db.prepare('INSERT INTO sales_orders(order_number,quotation_id,customer_id,customer_po_number,created_by,updated_by) VALUES(?,?,?,?,?,?) RETURNING id').get(tag+'_SO',quoteId,customer.id,snapshot.poNumber,owner.id,owner.id)).id;
  await db.prepare("INSERT INTO crm_order_workflows(sales_order_id,customer_id,po_key,source_quote_version,source_quote_snapshot,public_snapshot,private_snapshot,created_by) VALUES(?,?,?,3,?::text::jsonb,?::text::jsonb,'{}',?)").run(orderId,customer.id,snapshot.poNumber,JSON.stringify(quote),JSON.stringify(snapshot),owner.id);
  await writeAudit(db,{userId:owner.id,entity:'SALES_ORDER_WORKFLOW',recordId:orderId,action:'TEST_FIXTURE',reason});
  await db.prepare("INSERT INTO crm_sales_intakes(id,company_id,credential_id,message_type,source_system,mailbox,message_id,source_received_at,original_payload,normalized,business_hash,customer_id,sales_order_id,assigned_to,created_by,updated_by) VALUES(?,?,?,'CUSTOMER_PO','ROLLBACK_TEST','mailbox@example.test',?,now(),'{}',?::text::jsonb,?,?,?,?,?,?)").all(intakeId,credential.company_id,credential.id,tag,JSON.stringify({header:{poNumber:snapshot.poNumber},provenance:{reference:emailId}}),'a'.repeat(64),customer.id,orderId,owner.id,owner.id,owner.id);
 });pass('Labelled existing-schema quote, PO and email-thread fixtures created inside outer rollback');
 const input={department:'SALES',companyId:credential.company_id,intakeId,phase:'RESPONSE',kind:'PO_CORRECTION',standardize:true,reason};
 const created=await replies.create(owner,input);assert.ok(created.draftId);assert.equal((await replies.create(owner,input)).draftId,created.draftId);pass('Correction draft is generated once from the exact linked PO and approved quote');
 let state=await outbound.gateStatus(owner,created.draftId);assert.match(state.draft.body,/customer PO 3; quotation 2/);assert.equal(state.draft.selfApprovalAllowed,false);
 await assert.rejects(()=>outbound.approve(owner,created.draftId,reason,state.draft.contentFingerprint),{code:'INDEPENDENT_REVIEW_REQUIRED'});pass('Original sender/thread retained and maker cannot approve correction');
 await outbound.setChecklist(owner,customer.id,'missing_information',true,reason);await automation.update(owner,'sales_reply',{enabled:true,reason});
 await outbound.approve(checker,created.draftId,reason,state.draft.contentFingerprint);state=await outbound.gateStatus(checker,created.draftId);assert.equal(state.passed,true,JSON.stringify(state.results));pass('Normal gates and independent approval pass with captured provider only');
 await modules.transactions.run(owner,reason,async()=>{await db.prepare("SELECT set_config('mehta.order_write','authorized',true)").get();snapshot={...snapshot,poTotal:'476.72',lines:[{...snapshot.lines[0],quantity:'4'}]};await db.prepare('UPDATE crm_order_workflows SET public_snapshot=?::text::jsonb,version=version+1 WHERE sales_order_id=?').run(JSON.stringify(snapshot),orderId);await writeAudit(db,{userId:owner.id,entity:'SALES_ORDER_WORKFLOW',recordId:orderId,action:'TEST_REVISE',reason});});
 assert.equal((await outbound.gateStatus(checker,created.draftId)).passed,false);pass('A revised PO blocks the previously approved correction');
 state=await replies.refresh(checker,created.draftId,reason);assert.equal(state.draft.status,'DRAFT');assert.equal(state.draft.approved,false);assert.match(state.draft.body,/customer PO 4; quotation 2/);pass('Refresh rebuilds the exact comparison and clears the old approval');
 await outbound.approve(checker,created.draftId,reason,state.draft.contentFingerprint);state=await outbound.gateStatus(checker,created.draftId);
 assert.equal((await outbound.send(checker,created.draftId,'captured-po-correction',state.draft.contentFingerprint)).status,'SENT');assert.equal((await outbound.send(checker,created.draftId,'captured-po-correction',state.draft.contentFingerprint)).replay,true);assert.equal(calls,1);pass('Captured sending and replay use the original thread and call the provider once');
},{productionTransactions:true});console.log(JSON.stringify({status:'PASS',checks,capturedProviderCalls:calls,realEmailsSent:0,cleanup:'All fixture records, approvals and switches rolled back; no production business values retained'}));}
finally{clearInterval(hold);}
