import test from 'node:test';
import assert from 'node:assert/strict';
import {replyContent,normalizeReplyAddresses,DEPARTMENTS} from '../src/modules/outbound/reply-content.js';
import {SmtpOutboundMailer} from '../src/modules/outbound/smtp-mailer.js';
import {OutboundService} from '../src/modules/outbound/outbound-service.js';
import {ReplyDraftService} from '../src/modules/outbound/reply-service.js';
import {RegisteredEmailGate,BankRecipientGate,VerifiedRecordGate,ManualResponseGate} from '../src/modules/outbound/gates.js';
import {OutboundController} from '../src/modules/outbound/outbound-controller.js';
import {validate} from '../src/core/schema.js';
import {outboundFingerprint} from '../src/modules/outbound/content-fingerprint.js';
import {fingerprint} from '../src/core/runtime.js';

for(const department of DEPARTMENTS)test(`${department}: generated acknowledgement contains no invented business result`,()=>{
 const r=replyContent({department,subject:'ZZTEST_ request',reference:'ZZTEST_1'},'ACKNOWLEDGEMENT');
 assert.equal(r.subject,'Re: ZZTEST_ request');assert.match(r.body,/received your request/);assert.match(r.body,/ZZTEST_1/);
 assert.doesNotMatch(r.body,/stock is available|payment has been received|warranty approved|₹|\b\d+\.\d{2}\b/i);
});
test('Generated subject cannot inject headers and suggestions remain exact plain text',()=>{
 const r=replyContent({department:'SALES',subject:'Re: ZZTEST_\r\nBcc: bad@example.test'},'RESPONSE','A reviewed suggestion');assert.doesNotMatch(r.subject,/[\r\n]/);assert.equal(r.body,'A reviewed suggestion');
 assert.throws(()=>replyContent({department:'OTHER'},'RESPONSE'));
 assert.throws(()=>replyContent({department:'SALES'},'SEND','text'));
 assert.throws(()=>replyContent({department:'SALES'},'RESPONSE','\u0000'));
});
test('Recipient normalisation retains only unique valid addresses across TO and CC',()=>{
 assert.deepEqual(normalizeReplyAddresses(['USER@example.test','user@example.test'],['user@example.test','COPY@example.test']),{recipients:['user@example.test'],cc:['copy@example.test']});
 for(const r of [[],['bad'],['a@example.test\r\nBcc: x@example.test'],[{}]])assert.throws(()=>normalizeReplyAddresses(r));
});
test('Registered recipient and bank exclusions cover CC too',async()=>{
 assert.equal((await new RegisteredEmailGate().check({draft:{recipients:['a@example.test'],cc:['unknown@example.test']},registeredEmails:['a@example.test']})).passed,false);
 assert.equal((await new BankRecipientGate({isBankAddress:async v=>v==='bank@example.test'}).check({draft:{recipients:['a@example.test'],cc:['bank@example.test']}})).passed,false);
 assert.equal((await new VerifiedRecordGate().check({customer:{status:'ACTIVE',approvalState:'PENDING_APPROVAL'}})).passed,false);
});
const config={smtpHost:'smtp.example.test',smtpPort:587,smtpSecure:false,smtpUser:'user@example.test',smtpPassword:'ZZTEST_SECRET',smtpFrom:'user@example.test'};
test('SMTP adapter preserves verified sender/thread and produces a deterministic message identity',async()=>{
 let options,mail,closed=false;
 const provider=new SmtpOutboundMailer(config,{transportFactory:o=>{options=o;return {sendMail:async m=>{mail=m;return {accepted:['to@example.test','copy@example.test'],messageId:m.messageId};},close:()=>{closed=true;}};}});
 const input={to:['to@example.test'],cc:['copy@example.test'],subject:'ZZTEST_',text:'Test only',mailbox:'user@example.test',draftId:'a',idempotencyKey:'one',inReplyTo:'<source@example.test>'};
 const first=await provider.send(input),second=await provider.send(input);
 assert.equal(first.messageId,second.messageId);assert.equal(mail.from,config.smtpFrom);assert.equal(mail.inReplyTo,input.inReplyTo);assert.equal(mail.headers['X-Auto-Response-Suppress'],'All');assert.equal(options.requireTLS,true);assert.equal(options.tls.rejectUnauthorized,true);assert.equal(closed,true);
 assert.throws(()=>provider.account('other@example.test'),e=>e.code==='SENDER_NOT_CONFIGURED');
});
test('SMTP authentication errors do not expose passwords',async()=>{
 const provider=new SmtpOutboundMailer(config,{transportFactory:()=>({sendMail:async()=>{throw Object.assign(new Error(config.smtpPassword),{code:'EAUTH'});}})});
 await assert.rejects(()=>provider.send({to:['a@example.test'],subject:'ZZTEST_',text:'Test',draftId:'1',idempotencyKey:'k'}),e=>e.code==='PROVIDER_REJECTED'&&e.deliveryUncertain===false&&!e.message.includes(config.smtpPassword));
});
test('Partial acceptance and missing receipts remain uncertain',async()=>{
 for(const receipt of [{accepted:['a@example.test'],messageId:'one'},{accepted:['a@example.test','b@example.test']}]){
  const provider=new SmtpOutboundMailer(config,{transportFactory:()=>({sendMail:async()=>receipt})});
  await assert.rejects(()=>provider.send({to:['a@example.test','b@example.test'],subject:'ZZTEST_',text:'Test',draftId:'1',idempotencyKey:'k'}),e=>e.deliveryUncertain===true);
 }
});
test('Mailbox-specific credentials cannot fall back to another mailbox',()=>{
 const p=new SmtpOutboundMailer({...config,outboundSmtpAccounts:[{mailbox:'second@example.test',host:'smtp.second.test',port:465,secure:true,from:'second@example.test'}]});assert.equal(p.account('second@example.test').host,'smtp.second.test');assert.throws(()=>p.account('third@example.test'));
});
test('A socket failure after an unknown SMTP stage is not safe to resend',async()=>{
 const provider=new SmtpOutboundMailer(config,{transportFactory:()=>({sendMail:async()=>{throw Object.assign(new Error('Connection interrupted'),{code:'ESOCKET'});}})});
 await assert.rejects(()=>provider.send({to:['a@example.test'],subject:'ZZTEST_',text:'Test',draftId:'1',idempotencyKey:'k'}),e=>e.code==='DELIVERY_UNCERTAIN'&&e.deliveryUncertain===true);
});

function harness(mailer){
 const row={id:'ZZTEST_DRAFT',status:'APPROVED',customer_id:1,created_by:1,updated_by:1,content_fingerprint:'a'.repeat(64),recipient_addresses:['a@example.test'],cc_addresses:[],subject:'ZZTEST_',body_text:'Test only',message_category:'sales_reply',workflow_key:'sales_reply',approval_request_id:'approval'};
 const attempts=[],events=[];
 const repository={lock:async()=>row,get:async()=>row,attemptByKey:async(id,key)=>attempts.find(a=>a.key===key),nextAttemptNumber:async()=>attempts.length+1,setStatus:async(id,status)=>{row.status=status;},insertAttempt:async a=>{const r={...a,id:String(attempts.length+1),key:a.key,provider_message_id:a.providerMessageId};attempts.push(r);return r;},customer:async()=>({status:'ACTIVE',approval_state:'APPROVED'}),approvalFor:async()=>({payload_fingerprint:row.content_fingerprint,approved_by:'Other employee'}),checklistTicked:async()=>true,manualResponseReason:async()=>null};
 const service=new OutboundService({repository,mailer,gates:[],emailDirectory:{registeredEmails:async()=>['a@example.test']},transactions:{run:async(a,r,fn)=>fn()},audit:{record:async e=>events.push(e)},access:{require(){}}});
 return {service,row,attempts,events};
}
test('Confirmed send is persisted once and a duplicate key never calls provider twice',async()=>{
 let calls=0;const h=harness({name:'fake',send:async()=>{calls++;return {messageId:'ZZTEST_PROVIDER'};}});
 const first=await h.service.send({id:2},h.row.id,'same'),second=await h.service.send({id:2},h.row.id,'same');assert.equal(first.status,'SENT');assert.equal(second.replay,true);assert.equal(calls,1);assert.equal(h.attempts.length,1);assert.equal(h.row.status,'SENT');
});
test('Rejected and unapproved messages never reach a provider',async()=>{
 for(const status of ['DRAFT','REJECTED','SENDING','SENT']){let calls=0;const h=harness({send:async()=>{calls++;}});h.row.status=status;await assert.rejects(()=>h.service.send({id:2},h.row.id,'new'));assert.equal(calls,0);}
});
test('Uncertain delivery holds SENDING; neither new nor repeated keys silently resend',async()=>{
 let calls=0;const h=harness({name:'fake',send:async()=>{calls++;throw Object.assign(new Error('Uncertain'),{deliveryUncertain:true});}});
 await assert.rejects(()=>h.service.send({id:2},h.row.id,'first'));assert.equal(h.row.status,'SENDING');
 await assert.rejects(()=>h.service.send({id:2},h.row.id,'first'),e=>e.code==='PREVIOUS_SEND_FAILED');await assert.rejects(()=>h.service.send({id:2},h.row.id,'another'),e=>e.code==='SEND_IN_PROGRESS');assert.equal(calls,1);
});
test('A definitive rejection can be retried only with a new explicit attempt key',async()=>{
 let calls=0;const h=harness({name:'fake',send:async()=>{calls++;throw Object.assign(new Error('Rejected'),{deliveryUncertain:false,code:'PROVIDER_REJECTED'});}});
 await assert.rejects(()=>h.service.send({id:2},h.row.id,'first'));assert.equal(h.row.status,'APPROVED');await assert.rejects(()=>h.service.send({id:2},h.row.id,'first'));assert.equal(calls,1);
});
test('Missing provider receipt does not become SENT',async()=>{const h=harness({name:'fake',send:async()=>({})});await assert.rejects(()=>h.service.send({id:2},h.row.id,'first'));assert.equal(h.row.status,'SENDING');});
test('Approval cannot be performed by the most recent text editor',async()=>{const h=harness({});h.row.status='DRAFT';h.row.updated_by=2;await assert.rejects(()=>h.service.approve({id:2},h.row.id,'Test review'),e=>e.code==='INDEPENDENT_REVIEW_REQUIRED');});

test('An authorised manual-response author can approve and send once; request activity retains both actions',async()=>{
 let calls=0;const h=harness({name:'fake',send:async()=>{calls++;return {messageId:'<test@example.test>'};}});
 h.row.status='DRAFT';const context={phase:'RESPONSE',manual:true,source_version:1,source_mailbox:'from@example.test',source_message_id:'<source@example.test>'};
 h.service.replies={assertAccess:async()=>context,context:async()=>context,selfApprovalAllowed:async()=>true,thread:async()=>({references:'<parent@example.test>'}),recordActivity:async(actor,id,action)=>h.events.push({actorId:actor.id,recordId:id,action})};
 h.service.repository.createApproval=async()=>({requestId:'approved'});h.service.repository.attachApproval=async()=>{h.row.status='APPROVED';h.row.approval_request_id='approved';};
 await h.service.approve({id:1},h.row.id,'Reviewed my manual response',h.row.content_fingerprint);
 assert.equal(h.row.status,'APPROVED');await h.service.send({id:1},h.row.id,'manual-send',h.row.content_fingerprint);await h.service.send({id:1},h.row.id,'manual-send',h.row.content_fingerprint);
 assert.equal(calls,1);assert.equal(h.events.filter(e=>e.action==='REPLY_SENT').length,1);assert.ok(h.events.some(e=>e.action==='REPLY_APPROVED'));
});

test('SMTP retains References ancestry and strips injected parent headers',async()=>{
 let mail;const provider=new SmtpOutboundMailer(config,{transportFactory:()=>({sendMail:async m=>{mail=m;return {accepted:['to@example.test'],messageId:m.messageId};}})});
 const input={to:['to@example.test'],subject:'Test',text:'Test',draftId:'d',idempotencyKey:'k',inReplyTo:'<source@example.test>',references:'<parent@example.test> <source@example.test>'};
 await provider.send(input);assert.equal(mail.references,'<parent@example.test> <source@example.test>');
 await provider.send({...input,references:'<parent@example.test>\r\nBcc: bad@example.test'});assert.equal(mail.references,'<source@example.test>');
});
test('Source version or recipient changes block a generated reply',async()=>{
 const replies=new ReplyDraftService({operationsFacts:async()=>({requiresReview:false})});const source={version:2,customerId:1,verifiedEmail:true,sender:'a@example.test',inReplyTo:'<source@example.test>',row:{status:'APPROVED'}};
 replies.context=async()=>({department:'OPERATIONS',intake_id:'source',company_id:'company',source_version:1,source_message_id:'<source@example.test>',phase:'RESPONSE',manual:true});replies.source=async()=>source;
 replies.assertManualRecipients=async()=>{}; // Subject binding is covered separately; this case isolates source-version/recipient changes on a staff follow-up.
 assert.equal((await replies.check({id:'d',customerId:1,recipients:['a@example.test']})).passed,false);
 source.version=1;assert.equal((await replies.check({id:'d',customerId:1,recipients:['a@example.test']})).passed,true);
 assert.equal((await replies.check({id:'d',customerId:1,recipients:['other@example.test']})).passed,false);
 source.bank=true;assert.equal((await replies.check({id:'d',customerId:1,recipients:['a@example.test']})).passed,false);
});
test('Unreviewed financial and stock responses remain blocked; receipt acknowledgement stays distinct',async()=>{
 for(const department of ['ACCOUNTS','OPERATIONS']){
  const r=new ReplyDraftService({});r.context=async()=>({department,intake_id:'s',company_id:'c',source_version:1,phase:'RESPONSE'});r.source=async()=>({version:1,customerId:1,verifiedEmail:true,sender:'a@example.test',row:{status:'REVIEWED'}});
  assert.equal((await r.check({id:'d',customerId:1,recipients:['a@example.test']})).passed,false);
 }
});
test('Reply proposal API never accepts a staff-shaped or wrong-scope service principal',async()=>{const r=new ReplyDraftService({});await assert.rejects(()=>r.propose({id:1},{}));await assert.rejects(()=>r.propose({kind:'AUTOMATION_SERVICE',scope:'automation.write.intake'},{}));});

test('Original creator remains unable to approve after another employee edits',async()=>{
 const h=harness({});h.row.status='DRAFT';h.row.updated_by=2;
 await assert.rejects(()=>h.service.approve({id:1},h.row.id,'Review original'),e=>e.code==='INDEPENDENT_REVIEW_REQUIRED');
});
test('Service-level editing rejects empty content and injected headers before writing',async()=>{
 const h=harness({});
 for(const input of [{subject:'Bad\r\nBcc: x@example.test',body:'Text'},{subject:'Good',body:'   '},{subject:'',body:'Text'}])
  await assert.rejects(()=>h.service.editDraft({id:2},h.row.id,{recipients:['a@example.test'],...input,reason:'Test invalid text'}));
});
test('Manual-response checks include linked product exclusions',async()=>{
 const h=harness({});let received;
 h.service.repository.itemIds=async()=>[12,18];
 h.service.repository.manualResponseReason=async(customerId,items)=>{received=items;return 'item blocked';};
 await h.service.evaluate(h.row);assert.deepEqual(received,[12,18]);
});
test('Missing saved source email does not issue a malformed UUID lookup',async()=>{
 const r=new ReplyDraftService({transactions:{run:async(a,why,fn)=>fn()},db:{prepare(){throw new Error('No source-email lookup allowed');}}});
 r.source=async()=>({emailId:'external-message-id',verifiedEmail:false,bank:false});
 r.create=async()=>({status:'REVIEW_REQUIRED',draftId:null});
 assert.deepEqual(await r.capture({id:1},'SALES','source','company'),[{status:'REVIEW_REQUIRED',draftId:null}]);
});
test('Bank sources are ignored before reading proposals or creating any drafts',async()=>{
 const r=new ReplyDraftService({transactions:{run:async(a,why,fn)=>fn()}});r.source=async()=>({bank:true});
 r.create=async()=>{throw new Error('Must never create bank drafts');};
 assert.deepEqual(await r.capture({id:1},'ACCOUNTS','source','company'),[{status:'IGNORED',draftId:null}]);
});
test('Existing source-phase draft is reused without overwriting employee edits',async()=>{
 const r=new ReplyDraftService({transactions:{run:async(a,why,fn)=>fn()},db:{prepare(sql){return {get:async()=>sql.includes('outbound_reply_contexts')?{draft_id:'existing'}:null};}}});
 r.source=async()=>({bank:false});
 const result=await r.create({id:1},{department:'SALES',intakeId:'source',companyId:'company',phase:'RESPONSE',proposal:'Different text',reason:'Repeat proposal'},true);
 assert.deepEqual(result,{status:'DRAFT_EXISTS',draftId:'existing',duplicate:true});
});
test('Terminal source requests and unapproved commercial responses cannot send',async()=>{
 const r=new ReplyDraftService({db:{prepare:()=>({get:async()=>({status:'DRAFT'})})}});
 r.context=async()=>({department:'SALES',intake_id:'source',company_id:'company',source_version:1,phase:'RESPONSE'});
 const source={customerId:1,version:1,verifiedEmail:true,sender:'a@example.test',row:{status:'CANCELLED'}};r.source=async()=>source;
 const d={id:'d',customerId:1,recipients:['a@example.test']};
 assert.equal((await r.check(d)).passed,false);source.row={status:'PREPARED',quotation_id:10};
 assert.equal((await r.check(d)).passed,false);
});
test('Commercial reply approval reads the authoritative quotation workflow status',async()=>{
 const quote={status:'APPROVED',version:3,customer_id:1,company_id:'company'};
 let checked=false;const r=new ReplyDraftService({quotationApproval:async()=>{checked=true;},db:{prepare:sql=>{assert.match(sql,/LEFT JOIN crm_quotation_workflows/);return {get:async()=>quote};}}});
 r.context=async()=>({department:'SALES',intake_id:'source',company_id:'company',source_version:1,phase:'RESPONSE'});
 r.source=async()=>({customerId:1,version:1,verifiedEmail:true,sender:'a@example.test',row:{status:'PREPARED',quotation_id:10}});
 const draft={id:'d',customerId:1,quotationId:10,linkedRecordVersion:3,recipients:['a@example.test']};
 assert.equal((await r.check(draft)).passed,true);assert.equal(checked,true);
 quote.version=4;assert.equal((await r.check(draft)).passed,false);quote.version=3;
 quote.company_id='other';assert.equal((await r.check(draft)).passed,false);quote.company_id='company';
 quote.customer_id=2;assert.equal((await r.check(draft)).passed,false);quote.customer_id=1;
 assert.equal((await r.check({...draft,linkedRecordVersion:null})).passed,false);
 r.quotationApproval=async()=>{throw Object.assign(new Error('Stale commercial evidence'),{status:409});};assert.equal((await r.check(draft)).passed,false);
});
test('Approved Operations requests still require current verified order and stock facts',async()=>{
 const r=new ReplyDraftService({operationsFacts:async()=>({requiresReview:true,reviewReasons:['Stock changed']})});
 r.context=async()=>({department:'OPERATIONS',intake_id:'s',company_id:'c',source_version:1,source_message_id:'<source@example.test>',phase:'RESPONSE',manual:true});r.assertManualRecipients=async()=>{};
 r.source=async()=>({customerId:1,version:1,verifiedEmail:true,sender:'a@example.test',inReplyTo:'<source@example.test>',row:{status:'APPROVED'}});
 const draft={id:'d',customerId:1,recipients:['a@example.test']};
 assert.equal((await r.check(draft)).passed,false);
 r.operationsFacts=async()=>{throw Object.assign(new Error('Owner changed'),{status:403});};assert.equal((await r.check(draft)).passed,false);
});
test('Financial replies require a current invoice and confirmed receipt before payment confirmation',async()=>{
 let invoice={status:'ISSUED',version:2,customer_id:1},receipt={kind:'RECEIPT',status:'CONFIRMED',customer_id:1};
 const r=new ReplyDraftService({db:{prepare:sql=>({get:async()=>sql.includes('billing_documents')?invoice:receipt})}});
 r.context=async()=>({department:'ACCOUNTS',intake_id:'s',company_id:'c',source_version:1,phase:'RESPONSE'});
 const source={customerId:1,version:1,verifiedEmail:true,sender:'a@example.test',row:{status:'APPROVED',category:'PAYMENT_CONFIRMATION',invoice_document_id:'invoice',finance_operation_id:'receipt',resolutions:{invoiceVersion:2,invoiceCompanyConfirmed:true}}};r.source=async()=>source;
 const draft={id:'d',customerId:1,recipients:['a@example.test']};
 assert.equal((await r.check(draft)).passed,false);source.row.status='COMPLETED';assert.equal((await r.check(draft)).passed,true);
 receipt.status='OPEN';assert.equal((await r.check(draft)).passed,false);receipt.status='CONFIRMED';invoice.version=3;assert.equal((await r.check(draft)).passed,false);
});
test('Draft create, edit and proposal form contracts preserve email paragraphs exactly',()=>{
 const routes=new OutboundController({outbound:{}}).routes(),body='Dear Customer,\n\n  Item A\n\tItem B\n\nRegards';
 for(const method of ['POST','PUT']){
  const route=routes.find(r=>r.method===method&&r.path===(method==='POST'?'/api/v1/messages/drafts':'/api/v1/messages/drafts/:id'));
  const input={recipients:['a@example.test'],subject:'ZZTEST_',body,...(method==='POST'?{customerId:1,category:'sales_reply'}:{reason:'Review paragraphs'})};
  assert.equal(validate(route.body,input).body,body);
  assert.throws(()=>validate(route.body,{...input,subject:'ZZTEST_\r\nBcc: bad@example.test'}));
 }
 const route=routes.find(r=>r.path==='/api/v1/messages/reply-drafts');
 assert.equal(validate(route.body,{department:'SALES',companyId:'84409d59-74f3-4793-8e9d-a0bf7b2c0c8e',intakeId:'84409d59-74f3-4793-8e9d-a0bf7b2c0c8e',phase:'RESPONSE',proposal:body,reason:'Review paragraphs'}).proposal,body);
});
test('A proposal received before customer matching is used when staff later prepare the draft',async()=>{
 let content,linked=false;
 const db={prepare:sql=>({get:async()=>sql.includes('SELECT id,body_text FROM outbound_reply_proposals')?{id:'proposal',body_text:'Reviewed suggestion\n\nOriginal paragraphs'}:null,all:async()=>[],run:async()=>{if(sql.startsWith('UPDATE outbound_reply_proposals'))linked=true;}})};
 const r=new ReplyDraftService({db,transactions:{run:async(a,reason,fn)=>fn()},audit:{record:async()=>{}},outbound:{createDraft:async(actor,input)=>{content=input;return {id:'draft'};}}});
 r.source=async()=>({bank:false,customerId:1,verifiedEmail:true,mailbox:'mailbox@example.test',sender:'customer@example.test',emailId:'email',department:'SALES',subject:'ZZTEST_',version:1,row:{},href:'/incoming-requests'});
 await r.create({id:1},{department:'SALES',intakeId:'source',companyId:'company',phase:'RESPONSE',reason:'Customer match reviewed'},true);
 assert.equal(content.body,'Reviewed suggestion\n\nOriginal paragraphs');assert.equal(linked,true);
});
for(const phase of ['ACKNOWLEDGEMENT','RESPONSE'])test(phase+' retains the appropriate commercial links without changing send gates',async()=>{
 let content;
 const db={prepare:()=>({get:async()=>null,all:async()=>[],run:async()=>{}})};
 const r=new ReplyDraftService({db,transactions:{run:async(a,reason,fn)=>fn()},audit:{record:async()=>{}},outbound:{createDraft:async(actor,input)=>{content=input;return {id:'draft'};}}});
 r.source=async()=>({bank:false,customerId:1,verifiedEmail:true,mailbox:'mailbox@example.test',sender:'customer@example.test',department:'SALES',subject:'ZZTEST_',version:1,row:{enquiry_id:2,quotation_id:3,sales_order_id:4},href:'/incoming-requests'});
 await r.create({id:1},{department:'SALES',intakeId:'source',companyId:'company',phase,reason:'Review receipt versus commercial response'},true);
 assert.equal(content.enquiryId,2);assert.equal(content.quotationId,phase==='RESPONSE'?3:undefined);assert.equal(content.salesOrderId,phase==='RESPONSE'?4:undefined);
});
for(const phase of ['ACKNOWLEDGEMENT','RESPONSE'])test(phase+' source refresh updates existing links and invalidates approval',async()=>{
 const updates=[];let cleared=false;
 const db={prepare:sql=>({get:async()=>({version:6}),run:async(...args)=>{assert.equal(cleared,true,'Clear approval before changing protected links');updates.push({sql,args});}})};
 const r=new ReplyDraftService({db,transactions:{run:async(a,reason,fn)=>fn()},audit:{record:async()=>{}},outbound:{repository:{lock:async()=>({status:'APPROVED',customer_id:1}),clearApproval:async()=>{cleared=true;}},gateStatus:async()=>({passed:false})}});
 r.assertAccess=async()=>({department:'SALES',intake_id:'source',company_id:'company',phase});r.source=async()=>({bank:false,customerId:1,version:2,row:{enquiry_id:2,quotation_id:3,sales_order_id:4}});
 await r.refresh({id:1},'draft','Recheck the new source version');assert.equal(cleared,true);
 const links=updates.find(x=>x.sql.startsWith('UPDATE email_drafts'));assert.deepEqual(links.args.slice(0,4),[2,phase==='RESPONSE'?3:null,phase==='RESPONSE'?4:null,phase==='RESPONSE'?6:null]);assert.match(links.args[4],/^[a-f0-9]{64}$/);assert.equal(links.args[5],'draft');
});
test('An acknowledgement cannot evade a source-product manual-response exclusion',async()=>{
 let sent=false;const h=harness({name:'must-not-send',send:async()=>{sent=true;return {messageId:'BAD'};}});
 h.row.quotation_id=null;h.service.repository.itemIds=async()=>[];
 h.service.replies={assertAccess:async()=>null,itemIds:async()=>[77]};h.service.gates=[new ManualResponseGate()];
 h.service.repository.manualResponseReason=async(customerId,items)=>{assert.deepEqual(items,[77]);return 'Source product requires a manual response';};
 await assert.rejects(()=>h.service.send({id:2},h.row.id,'source-exclusion'),e=>e.code==='GATE_BLOCKED');assert.equal(sent,false);assert.equal(h.attempts.length,0);
});
test('Source product lookup reuses existing canonical line relations instead of trusting email text',async()=>{
 let links;const r=new ReplyDraftService({outbound:{repository:{itemIds:async value=>{links=value;return [77];}}}});
 r.context=async()=>({department:'SALES',intake_id:'source',company_id:'company'});r.source=async()=>({row:{enquiry_id:1,quotation_id:2,sales_order_id:3}});
 assert.deepEqual(await r.itemIds('draft'),[77]);assert.deepEqual(links,{enquiryId:1,quotationId:2,salesOrderId:3});
 r.context=async()=>null;assert.deepEqual(await r.itemIds('manual draft'),[]);
});
test('Approval fingerprint changes for a new source revision or linked document, even with unchanged text',()=>{
 const content={recipients:['a@example.test'],cc:[],subject:'SAMPLE',body:'Reviewed exact text'},binding={sourceVersion:1,quotationId:10,linkedRecordVersion:2};
 const original=outboundFingerprint(content,binding);
 for(const change of [{sourceVersion:2},{quotationId:11},{linkedRecordVersion:3},{salesOrderId:12}])assert.notEqual(outboundFingerprint(content,{...binding,...change}),original);
 assert.equal(outboundFingerprint(content),fingerprint(content));
});
