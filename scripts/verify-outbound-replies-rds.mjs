import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {withAuthorizedRdsRollbackVerification} from '../test-support/transaction.js';
import {createModules} from '../src/modules/container.js';
import {getConfig} from '../src/config.js';
import {DEPARTMENTS,replyWorkflow} from '../src/modules/outbound/reply-content.js';
import fs from 'node:fs';

// Explicit opt-in and the existing exact-target/uncommittable rollback harness apply.
// The injected provider is the only mailer: this verifier cannot send real email.
const tag='ZZTEST_REPLY_'+randomUUID(),reason=tag+' rollback verification';
const args=process.argv.slice(2);if(args.length>1||args.some(a=>!['--refresh-only','--manual-only'].includes(a)))throw Error('Use --refresh-only, --manual-only or no arguments.');
const refreshOnly=args.includes('--refresh-only'),manualOnly=args.includes('--manual-only');
let checks=0,providerCalls=0;
await withAuthorizedRdsRollbackVerification(async db=>{
 assert.ok((await db.prepare("SELECT to_regclass('public.outbound_reply_contexts') AS relation").get()).relation,'Apply guarded migration 0087 before running this verifier.');
 const modules=createModules({db,config:getConfig(),outboundMailer:{name:'rollback-only-fake',readiness:()=>({passed:true,message:'Test provider; no email leaves this process.'}),send:async()=>({messageId:'<'+tag+'-'+(++providerCalls)+'@example.test>'})}});
 await modules.ready();
 const {outbound,replies,automation}=modules.services;
 const owner=await db.prepare("SELECT id,role FROM users WHERE role='OWNER' AND status='ACTIVE' ORDER BY id LIMIT 1").get();assert.ok(owner);
 const credential=await db.prepare('SELECT c.id,x.company_id FROM automation_service_credentials c JOIN automation_service_companies x ON x.credential_id=c.id ORDER BY c.created_at LIMIT 1').get();assert.ok(credential);
 let checker,customer,account;const intakeIds={};
 await modules.transactions.run(owner,reason,async()=>{
  checker={...(await db.prepare("INSERT INTO users(name,email,role,password_hash,must_change_password) VALUES(?,?,'OWNER','not-a-login',0) RETURNING id").get(tag,tag+'@example.test')),role:'OWNER'};
  customer=await db.prepare('INSERT INTO customers(name,normalized_name,created_by,updated_by) VALUES(?,?,?,?) RETURNING id').get(tag,tag.toLowerCase(),owner.id,owner.id);
  await db.prepare('INSERT INTO customer_contacts(customer_id,name,email) VALUES(?,?,?)').run(customer.id,tag,'customer@example.test');
  await db.prepare("INSERT INTO crm_customer_onboarding(customer_id,status,submitted_by,decided_by,decided_at,decision_reason,created_by,updated_by) VALUES(?,'APPROVED',?,?,now(),?,?,?)").all(customer.id,owner.id,checker.id,reason,owner.id,checker.id);
  account=await db.prepare("INSERT INTO email_accounts(provider,mailbox_address,status,created_by) VALUES('ROLLBACK_TEST','mailbox@example.test','DISABLED',?) RETURNING id").get(owner.id);
 });
 const pass=message=>{checks++;console.log('PASS',message);};
 for(const department of refreshOnly?['SALES']:DEPARTMENTS){
  const emailId=randomUUID(),intakeId=randomUUID(),source={subject:tag+' '+department,sender:'customer@example.test',poNumbers:[]};
  intakeIds[department]=intakeId;
  await modules.transactions.run(owner,reason,async()=>{
   await db.prepare("INSERT INTO email_messages(id,email_account_id,provider_message_id,direction,sender_address,parsed_headers,status) VALUES(?,?,?,'INBOUND','customer@example.test',?::text::jsonb,'RECEIVED')").all(emailId,account.id,tag+department,JSON.stringify({subject:source.subject,'Message-ID':'<'+emailId+'@example.test>'}));
   if(department==='SALES'){
    await db.prepare("SELECT set_config('mehta.sales_intake_write','authorized',true)").get();
    await db.prepare("INSERT INTO crm_sales_intakes(id,company_id,credential_id,message_type,source_system,mailbox,message_id,source_received_at,original_payload,normalized,business_hash,customer_id,assigned_to,created_by,updated_by) VALUES(?,?,?,'CUSTOMER_PO','ROLLBACK_TEST','mailbox@example.test',?,now(),'{}',?::text::jsonb,?,?,?,?,?)").all(intakeId,credential.company_id,credential.id,tag,JSON.stringify({header:{poNumber:tag},provenance:{reference:emailId}}),'a'.repeat(64),customer.id,owner.id,owner.id,owner.id);
   }else{
    const table={OPERATIONS:'crm_operations_intakes',ACCOUNTS:'crm_accounts_intakes',CUSTOMER_SUPPORT:'crm_support_intakes'}[department];
    const key={OPERATIONS:'mehta.operations_intake_write',ACCOUNTS:'mehta.accounts_intake_write',CUSTOMER_SUPPORT:'mehta.support_intake_write'}[department];
    await db.prepare('SELECT set_config(?,\'authorized\',true)').get(key);
    if(department==='CUSTOMER_SUPPORT')await db.prepare(`INSERT INTO ${table}(id,company_id,credential_id,email_message_id,provider_message_id,source_hash,source,category,revision,payload,customer_id,assigned_to,backup_owner_id,received_at) VALUES(?,?,?,?,?,?,?::text::jsonb,'PRODUCT_ENQUIRY',1,'{}',?,?,?,now())`).all(intakeId,credential.company_id,credential.id,emailId,tag+department,'a'.repeat(64),JSON.stringify(source),customer.id,owner.id,checker.id);
    else await db.prepare(`INSERT INTO ${table}(id,company_id,credential_id,email_message_id,provider_message_id,request_hash,source,${department==='OPERATIONS'?'kind':'category'},customer_id,assigned_to,backup_owner_id) VALUES(?,?,?,?,?,?,?::text::jsonb,?,?,?,?)`).all(intakeId,credential.company_id,credential.id,emailId,tag+department,'a'.repeat(64),JSON.stringify(source),department==='OPERATIONS'?'STOCK':'INVOICE',customer.id,owner.id,checker.id);
   }
  });
  if(manualOnly){
   const role={SALES:'EXECUTIVE',OPERATIONS:'OPERATIONS_COORDINATOR',ACCOUNTS:'ACCOUNTS',CUSTOMER_SUPPORT:'CUSTOMER_SUPPORT'}[department];
   let staff;
   await modules.transactions.run(owner,reason,async()=>{
    for(const permission of ['outbound.read','outbound.approve'])await modules.services.access.setGrant(owner,{role,permission,granted:true,reason});
    staff={...(await db.prepare("INSERT INTO users(name,email,role,department,password_hash,must_change_password) VALUES(?,?,?,?,'not-a-login',0) RETURNING id").get(tag+department,tag+department+'@example.test',role,department)),role};
    const prefix={SALES:'sales',OPERATIONS:'operations',ACCOUNTS:'accounts',CUSTOMER_SUPPORT:'support'}[department];
    await db.prepare("SELECT set_config(?,'authorized',true)").get('mehta.'+prefix+'_intake_write');
    await db.prepare('UPDATE crm_'+prefix+'_intakes SET assigned_to=? WHERE id=?').run(staff.id,intakeId);
    await modules.services.access.load();
   });
   await modules.transactions.run(staff,reason,async()=>{
   replies.standardizer={rewrite:async text=>({body:department==='ACCOUNTS'?text:'Dear Customer,\n\n'+text+'\n\nRegards\nMehta Electric Corporation',status:department==='ACCOUNTS'?'RAW_FALLBACK':'STANDARDIZED',manualReviewRequired:true})};
   const input={department,companyId:credential.company_id,intakeId,phase:'RESPONSE',proposal:tag+' manual test reply; no commercial commitment.',standardize:true,reason};
   const created=await replies.create(staff,input);assert.ok(created.draftId);
   assert.equal((await replies.create(staff,input)).draftId,created.draftId);
   await assert.rejects(()=>replies.create(staff,{...input,proposal:'Different manual text'}),{status:409});
   let state=await outbound.gateStatus(staff,created.draftId);assert.equal(state.draft.selfApprovalAllowed,true);assert.equal(state.draft.generation.status,department==='ACCOUNTS'?'RAW_FALLBACK':'STANDARDIZED');
   await outbound.approve(staff,created.draftId,reason,state.draft.contentFingerprint);
   state=await outbound.gateStatus(staff,created.draftId);assert.equal(state.draft.status,'APPROVED');
   await outbound.editDraft(staff,created.draftId,{recipients:state.draft.recipients,cc:[],subject:state.draft.subject,body:state.draft.body+' Reviewed.',reason,expectedFingerprint:state.draft.contentFingerprint});
   state=await outbound.gateStatus(staff,created.draftId);assert.equal(state.draft.status,'DRAFT');assert.equal(state.draft.approved,false);
   await assert.rejects(()=>outbound.send(staff,created.draftId,'manual-not-approved',state.draft.contentFingerprint),e=>e.code==='DRAFT_NOT_APPROVED');
   const table={SALES:'crm_sales_intake_events',OPERATIONS:'crm_operations_intake_events',ACCOUNTS:'crm_accounts_intake_events',CUSTOMER_SUPPORT:'crm_support_intake_events'}[department];
   const events=await db.prepare('SELECT action FROM '+table+' WHERE intake_id=?').all(intakeId);for(const action of ['REPLY_TYPED','REPLY_APPROVED','REPLY_EDITED'])assert.ok(events.some(e=>e.action===action));
   const listed=await outbound.list(staff,{page:1,pageSize:100});assert.ok(listed.data.some(d=>d.id===created.draftId));
   pass(department+' manual response, repeat-safe generation, fallback flag, self-approval, edit invalidation and request timeline');
   });
   continue;
  }
  const principal={kind:'AUTOMATION_SERVICE',scope:'automation.write.drafts',companyId:credential.company_id,ownerId:owner.id};
  const proposal={department,emailMessageId:emailId,phase:'RESPONSE',body:tag+' proposed response; test only'};
  if(['OPERATIONS','CUSTOMER_SUPPORT'].includes(department)){
   const captured=await replies.capture(owner,department,intakeId,credential.company_id);assert.ok(captured.every(r=>r.status==='AUTOMATION_OWNED'&&r.draftId===null));
   const retained=await replies.propose(principal,proposal);assert.equal(retained.draftId,null);assert.ok(retained.proposalId);
   pass(department+' Make-owned initial replies are retained as source proposals without duplicate CRM drafts');
   continue;
  }
  const retained=await replies.propose(principal,proposal);assert.ok(retained.draftId);
  assert.equal((await replies.propose(principal,proposal)).draftId,retained.draftId);
  await assert.rejects(()=>replies.propose(principal,{...proposal,body:'Changed automation text'}),{status:409});pass(department+' proposal is retained once and changed retries are refused');
  if(refreshOnly)continue;
  const created=await replies.capture(owner,department,intakeId,credential.company_id),draftId=created.find(r=>r.status==='DRAFT')?.draftId;assert.ok(draftId);
  assert.equal((await replies.capture(owner,department,intakeId,credential.company_id))[0].draftId,draftId);
  assert.ok((await replies.sources(owner,department,credential.company_id)).some(r=>r.id===intakeId));pass(department+' source, acknowledgement and response share the same intake');
  let state=await outbound.gateStatus(owner,draftId);assert.equal(state.draft.replyContext.source_mailbox,'mailbox@example.test');
  await assert.rejects(()=>outbound.approve(owner,draftId,reason,state.draft.contentFingerprint),e=>e.code==='INDEPENDENT_REVIEW_REQUIRED');
  await replies.refresh(owner,draftId,reason);assert.equal((await outbound.gateStatus(owner,draftId)).draft.approved,false);pass(department+' source refresh preserves linkage and requires a new approval');
  await outbound.setChecklist(owner,customer.id,replyWorkflow(department),true,reason);
  await automation.update(owner,replyWorkflow(department),{enabled:true,reason});
  await outbound.approve(checker,draftId,reason,state.draft.contentFingerprint);
  state=await outbound.gateStatus(checker,draftId);assert.equal(state.passed,true,JSON.stringify(state.results));
  const key=randomUUID(),callsBefore=providerCalls;
  assert.equal((await outbound.send(checker,draftId,key,state.draft.contentFingerprint)).status,'SENT');
  assert.equal((await outbound.send(checker,draftId,key,state.draft.contentFingerprint)).replay,true);
  assert.equal(providerCalls,callsBefore+1);assert.equal((await outbound.gateStatus(checker,draftId)).attempts.length,1);pass(department+' independent approval and repeat-safe send record one fake provider receipt');
 }
 if(!manualOnly){
 const quotes=[];
 await modules.transactions.run(owner,reason,async()=>{
  for(let i=0;i<2;i++)quotes.push(await db.prepare("INSERT INTO quotations(quotation_number,customer_id,created_by,updated_by,valid_until) VALUES(?,?,?,?,'2026-12-31') RETURNING id").get(tag+'-quote-'+i,customer.id,owner.id,owner.id));
  await db.prepare("SELECT set_config('mehta.sales_intake_write','authorized',true)").get();
  await db.prepare('UPDATE crm_sales_intakes SET quotation_id=?,version=version+1 WHERE id=?').run(quotes[0].id,intakeIds.SALES);
 });
 const response=await replies.create(owner,{department:'SALES',companyId:credential.company_id,intakeId:intakeIds.SALES,phase:'RESPONSE',reason},true);
 assert.equal(response.status,'DRAFT_EXISTS');
 let responseState=await outbound.gateStatus(owner,response.draftId);assert.equal(responseState.draft.quotationId,null);
 // Reopening an existing draft must not silently rewrite its source or approval.
 // Exercise the same explicit Refresh source checks action as the staff UI.
 await replies.refresh(owner,response.draftId,reason);responseState=await outbound.gateStatus(owner,response.draftId);assert.equal(responseState.draft.quotationId,quotes[0].id);
 await outbound.approve(checker,response.draftId,reason,responseState.draft.contentFingerprint);
 await modules.transactions.run(owner,reason,async()=>{await db.prepare("SELECT set_config('mehta.sales_intake_write','authorized',true)").get();await db.prepare('UPDATE crm_sales_intakes SET quotation_id=?,version=version+1 WHERE id=?').run(quotes[1].id,intakeIds.SALES);});
 await replies.refresh(owner,response.draftId,reason);responseState=await outbound.gateStatus(owner,response.draftId);
 assert.equal(responseState.draft.quotationId,quotes[1].id);assert.equal(responseState.draft.status,'DRAFT');assert.equal(responseState.draft.approved,false);pass('A response refresh binds the latest quotation and invalidates the old independent approval');
 await replies.setExclusion(owner,{address:'customer@example.test',active:true,reason});
 assert.equal((await replies.exclusions(owner)).some(r=>r.address==='customer@example.test'&&r.active),true);pass('Owner exclusion registry is audited and queryable');
 const list=await outbound.list(owner,{page:1,pageSize:100});assert.ok(list.data.some(d=>d.subject.includes(tag)));pass('Existing draft list includes authorised department replies');
 }
},{productionTransactions:true});
const result={mode:manualOnly?'MANUAL_DEPARTMENT_REPLIES':refreshOnly?'SOURCE_REFRESH_ONLY':'FOUR_DEPARTMENT_REPLY_FLOW',passed:checks,providerCalls,realEmailsSent:0,cleanup:'All fixture rows, approvals, switches and send receipts rolled back.'};
fs.mkdirSync('verification-output/outbound-replies',{recursive:true});fs.writeFileSync('verification-output/outbound-replies/'+(manualOnly?'manual-departments':refreshOnly?'refresh-only':'four-departments')+'.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));
