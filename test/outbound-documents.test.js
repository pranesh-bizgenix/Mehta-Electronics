import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {pdfAttachment,pdfPackage,verifyStoredPackage,packageFingerprint,manualPdfAttachment,MAX_ATTACHMENT_BYTES,MAX_MANUAL_ATTACHMENT_BYTES} from '../src/modules/outbound/document-package.js';
import {DocumentDraftService} from '../src/modules/outbound/document-drafts.js';
import {DOCUMENT_MAIL_TYPES,DocumentMailSources} from '../src/modules/outbound/document-sources.js';
import {OutboundService} from '../src/modules/outbound/outbound-service.js';
import {outboundFingerprint} from '../src/modules/outbound/content-fingerprint.js';
import {ApprovalGate,VerifiedRecordGate,RegisteredEmailGate,ChecklistGate} from '../src/modules/outbound/gates.js';
import {SmtpOutboundMailer} from '../src/modules/outbound/smtp-mailer.js';
import {clarificationText} from '../src/modules/outbound/reply-content.js';
import {ReplyDraftService} from '../src/modules/outbound/reply-service.js';

const pdf=(name='document.pdf')=>({filename:name,bytes:Buffer.from('%PDF-1.7\nZZTEST_DOCUMENT\n%%EOF')});
const owner={id:1,role:'OWNER'},checker={id:2,role:'OWNER'};
for(const kind of ['SUPPORT','WARRANTY','RETURN'])test(`${kind}: reviewed case update uses a customer-safe PDF and existing case link`,async()=>{
 const id=randomUUID(),record={id,kind,reference:'ZZTEST_CASE',status:'RESOLVED',customer_id:10,owner_id:1,payload:{invoiceReference:'ZZTEST_INV',internalNotes:'NEVER_EXPOSE_INTERNAL_NOTES'}};
 const sources=new DocumentMailSources({db:{prepare:sql=>({get:async()=>({name:'ZZTEST_CUSTOMER'}),all:async()=>[{email:'customer@example.test'}]})},operations:{detail:async()=>({record})}});
 const source=await sources.resolve(owner,'SUPPORT_UPDATE',id);
 assert.equal(source.department,'CUSTOMER_SUPPORT');assert.equal(source.customerId,10);assert.match(source.href,new RegExp('open='+id));
 assert.equal(source.files.length,1);assert.equal(source.files[0].bytes.subarray(0,5).toString(),'%PDF-');assert.doesNotMatch(source.facts,/NEVER_EXPOSE/);
 record.status='OPEN';await assert.rejects(()=>sources.resolve(owner,'SUPPORT_UPDATE',id),/Approve or resolve/);
 record.status='RESOLVED';record.owner_id=99;await assert.rejects(()=>sources.supportCase({id:2,role:'CUSTOMER_SUPPORT'},id),/assigned/i);
});
test('Support preparation is triggered only by reviewed case actions, not an initial response',async()=>{
 const {OperationsController}=await import('../src/modules/operations/operations-controller.js');const calls=[];
 const controller=new OperationsController({operations:{act:async()=>({record:{kind:'SUPPORT',status:'RESOLVED'}})},outbound:{documents:{afterAction:async(...args)=>{calls.push(args);return {status:'DRAFT'};}}}});
 const action=controller.routes().find(r=>r.path.endsWith('/actions')).handler;
 await action({user:owner,params:{id:'case'},body:{action:'RESPOND'}});assert.equal(calls.length,0);
 await action({user:owner,params:{id:'case'},body:{action:'RESOLVE'}});assert.equal(calls.length,1);assert.equal(calls[0][1],'SUPPORT_UPDATE');
});
function harness(purpose='INVOICE'){
 const contexts=new Map(),files=new Map(),drafts=new Map(),events=[],sent=[],attempts=[];let rewrites=0;
 const source={purpose,recordId:randomUUID(),customerId:1,vendorId:null,department:DOCUMENT_MAIL_TYPES[purpose].department,registeredEmails:['customer@example.test'],facts:'Please find attached the verified document.',number:'ZZTEST_1',href:'/billing',sourceFingerprint:'a'.repeat(64),files:[pdf()],quotationId:null,salesOrderId:null};
 if(purpose.startsWith('SUPPLIER_')){source.customerId=null;source.vendorId=1;source.registeredEmails=['supplier@example.test'];}
 const db={prepare:sql=>({
  get:async(...a)=>{
   if(sql.startsWith('INSERT INTO outbound_document_contexts')){contexts.set(a[0],{draft_id:a[0],event_key:a[1],purpose:a[2],department:a[3],source_id:a[4],source_fingerprint:a[5],package_fingerprint:a[6],source_href:a[7],generation_status:a[8],origin:a[9]?JSON.parse(a[9]):null,created_by:a[10]});return {draft_id:a[0]};}
   if(sql.includes('FROM outbound_document_contexts WHERE draft_id'))return contexts.get(a[0]);
   if(sql.includes('FROM outbound_document_contexts WHERE event_key'))return [...contexts.values()].find(v=>v.event_key===a[0]);
   if(sql.startsWith('SELECT id,department,role,status FROM users'))return {id:a[0],role:'EXECUTIVE',department:'SALES',status:'ACTIVE'};
   return undefined;
  },all:async(...a)=>{
   if(sql.includes('FROM outbound_draft_attachments'))return files.get(a[0])??[];
   return [];
  },run:async(...a)=>{
   if(sql.startsWith('UPDATE outbound_document_contexts SET package_fingerprint'))contexts.get(a[1]).package_fingerprint=a[0];
   if(sql.startsWith('INSERT INTO outbound_document_contexts'))contexts.set(a[0],{draft_id:a[0],event_key:a[1],purpose:a[2],department:a[3],source_id:a[4],source_fingerprint:a[5],package_fingerprint:a[6],source_href:a[7],generation_status:a[8],origin:a[9]?JSON.parse(a[9]):null,created_by:a[10]});
   if(sql.startsWith('INSERT INTO outbound_draft_attachments')){const list=files.get(a[0])??[];list.push({id:randomUUID(),filename:a[2],sha256:a[3],bytes:a[4],finance_only:a[5]});files.set(a[0],list);}
  }
 })};
 const repository={insertDraft:async d=>{const row={id:randomUUID(),status:'DRAFT',recipient_addresses:d.recipients,cc_addresses:d.cc,subject:d.subject,body_text:d.body,content_fingerprint:d.fingerprint,customer_id:d.customerId,quotation_id:d.quotationId,sales_order_id:d.salesOrderId,message_category:d.category,workflow_key:null,created_by:d.actorId,updated_by:d.actorId};drafts.set(row.id,row);return row;},get:async id=>drafts.get(id),lock:async id=>drafts.get(id),customer:async()=>({status:'ACTIVE',approval_state:'APPROVED'}),checklistTicked:async()=>true,manualResponseReason:async()=>null,
  updateContent:async(id,d,actorId)=>{const row=drafts.get(id);Object.assign(row,{recipient_addresses:d.recipients,cc_addresses:d.cc,subject:d.subject,body_text:d.body,content_fingerprint:d.fingerprint,updated_by:actorId,status:'DRAFT',approval_request_id:null});return row;},
  createApproval:async()=>({requestId:'approval'}),attachApproval:async(id)=>{Object.assign(drafts.get(id),{status:'APPROVED',approval_request_id:'approval'});},approvalFor:async row=>row.approval_request_id?{payload_fingerprint:row.content_fingerprint,approved_by:'Checker'}:null,
  attempts:async()=>[],attemptByKey:async(id,key)=>attempts.find(a=>a.draftId===id&&a.key===key),nextAttemptNumber:async()=>attempts.length+1,setStatus:async(id,status)=>{drafts.get(id).status=status;},insertAttempt:async a=>{const result={...a,id:randomUUID(),provider_message_id:a.providerMessageId};attempts.push(result);return result;}};
 const audit={record:async e=>events.push(e)},transactions={run:async(a,r,fn)=>fn()},outbound=new OutboundService({repository,transactions,audit,access:{require(){}},emailDirectory:{registeredEmails:async()=>source.registeredEmails},gates:[new VerifiedRecordGate(),new RegisteredEmailGate(),new ChecklistGate(),new ApprovalGate()],mailer:{name:'CAPTURE_ONLY',send:async message=>{sent.push(message);return {messageId:'ZZTEST_PROVIDER_RECEIPT'};}}});
 outbound.replies={context:async()=>null,assertAccess:async(actor,id)=>{if(contexts.has(id))return documents.assertAccess(actor,id);},thread:async()=>null};
 const documents=new DocumentDraftService({db,outbound,audit,transactions,sources:{access:async()=>{},resolve:async()=>({...source})},standardizer:{rewrite:async text=>{rewrites++;return {body:'Dear Customer,\n\n'+text+'\n\nRegards\nMehta Electric Corporation',status:'STANDARDIZED'};}}});outbound.documents=documents;
 const input=()=>({purpose,recordId:source.recordId,reason:'ZZTEST_prepare_email'});
 return {source,input,documents,outbound,contexts,files,drafts,events,sent,attempts,rewrites:()=>rewrites};
}
test('PDF packages reject paths, headers, non-PDFs, oversized and duplicate files',()=>{
 for(const filename of ['../secret.pdf','C:\\secret.pdf','x\r\n.pdf','evil.txt'])assert.throws(()=>pdfAttachment(pdf(filename)));
 assert.throws(()=>pdfAttachment({filename:'bad.pdf',bytes:Buffer.from('not a PDF')}));
 assert.throws(()=>pdfAttachment({filename:'large.pdf',bytes:Buffer.alloc(MAX_ATTACHMENT_BYTES+1)}));
 assert.throws(()=>pdfPackage([pdf(),pdf()]));assert.throws(()=>pdfPackage(Array.from({length:9},(_,i)=>pdf(i+'.pdf'))));
 const rows=pdfPackage([pdf()]);assert.throws(()=>verifyStoredPackage([{...rows[0],bytes:Buffer.from('%PDF-tampered')}]),/integrity/);
});

test('Manual PDF uploads require bounded canonical bytes and a complete PDF signature',()=>{
 const bytes=pdf().bytes,valid={filename:'supporting.pdf',base64:bytes.toString('base64')};
 assert.deepEqual(manualPdfAttachment(valid).content,bytes);
 for(const patch of [{filename:'../private.pdf'},{filename:'header\r\n.pdf'},{filename:'file.html'},{base64:Buffer.from('<html>bad</html>%%EOF').toString('base64')},{base64:Buffer.from('%PDF-1.7 truncated').toString('base64')},{base64:'a==='},{base64:'not base64'},{base64:Buffer.alloc(MAX_MANUAL_ATTACHMENT_BYTES+1).toString('base64')}])assert.throws(()=>manualPdfAttachment({...valid,...patch}));
});

test('Adding a manual PDF preserves generated files, invalidates approval and is repeat safe',async()=>{
 const h=harness(),d=await h.documents.prepare(owner,h.input()),row=h.drafts.get(d.draftId);
 await h.outbound.approve(checker,row.id,'ZZTEST approve',row.content_fingerprint);
 const input={filename:'supporting.pdf',base64:pdf().bytes.toString('base64'),reason:'ZZTEST evidence',expectedFingerprint:row.content_fingerprint};
 const uploaded=await h.documents.upload(owner,row.id,input);
 assert.equal(uploaded.status,'DRAFT');assert.equal(row.approval_request_id,null);assert.equal(h.files.get(row.id).length,2);
 assert.equal((await h.documents.check(owner,row)).files.length,2);assert.equal(h.sent.length,0);
 assert.equal((await h.documents.upload(owner,row.id,input)).duplicate,true);assert.equal(h.files.get(row.id).length,2);
 assert.equal(h.events.filter(e=>e.action==='MANUAL_PDF_ATTACHED').length,1);
 await h.outbound.approve(checker,row.id,'ZZTEST review all attachments',row.content_fingerprint);
 await h.outbound.send(checker,row.id,'manual-files',row.content_fingerprint);
 assert.equal(h.sent[0].attachments.length,2);assert.deepEqual(h.sent[0].attachments[1].content,pdf().bytes);
});

test('Manual-only reply attachments are bound to approval and included by the existing sender',async()=>{
 const h=harness('QUOTATION');
 const row=await h.outbound.repository.insertDraft({customerId:1,recipients:['customer@example.test'],cc:[],subject:'ZZTEST response',body:'Reviewed response.',category:'sales_reply',actorId:owner.id,fingerprint:'a'.repeat(64)});
 await h.documents.upload(owner,row.id,{filename:'evidence.pdf',base64:pdf().bytes.toString('base64'),reason:'ZZTEST evidence',expectedFingerprint:row.content_fingerprint});
 assert.equal(await h.documents.context(row.id),undefined);assert.equal((await h.documents.check(owner,row)).files.length,1);
 await h.outbound.approve(checker,row.id,'ZZTEST independent review',row.content_fingerprint);
 await h.outbound.send(checker,row.id,'manual-only',row.content_fingerprint);assert.equal(h.sent[0].attachments.length,1);
});

test('Manual uploads reject closed drafts, stale changes, duplicate names and acknowledgements',async()=>{
 for(const scenario of ['closed','stale','duplicate','ack']){
  const h=harness(),d=await h.documents.prepare(owner,h.input()),row=h.drafts.get(d.draftId);
  const b={filename:'evidence.pdf',base64:pdf().bytes.toString('base64'),reason:'ZZTEST upload',expectedFingerprint:row.content_fingerprint};
  if(scenario==='closed')row.status='SENT';
  if(scenario==='stale')b.expectedFingerprint='0'.repeat(64);
  if(scenario==='duplicate'){b.filename='document.pdf';b.base64=Buffer.from('%PDF-1.7\nDIFFERENT\n%%EOF').toString('base64');}
  if(scenario==='ack')h.outbound.replies.context=async()=>({phase:'ACKNOWLEDGEMENT'});
  await assert.rejects(()=>h.documents.upload(owner,row.id,b));assert.equal(h.files.get(row.id).length,1);assert.equal(h.sent.length,0);
 }
});

test('Uploaded bytes cannot change after approval without blocking delivery',async()=>{
 const h=harness(),d=await h.documents.prepare(owner,h.input()),row=h.drafts.get(d.draftId);
 await h.documents.upload(owner,row.id,{filename:'evidence.pdf',base64:pdf().bytes.toString('base64'),reason:'ZZTEST evidence',expectedFingerprint:row.content_fingerprint});
 await h.outbound.approve(checker,row.id,'ZZTEST review all',row.content_fingerprint);
 h.files.get(row.id)[1].bytes=Buffer.from('%PDF-1.7\nTAMPERED\n%%EOF');
 await assert.rejects(()=>h.outbound.send(checker,row.id,'changed-files',row.content_fingerprint));assert.equal(h.sent.length,0);
});

test('Cross-department staff cannot upload files into another department draft',async()=>{
 const h=harness('INVOICE'),d=await h.documents.prepare(owner,h.input()),row=h.drafts.get(d.draftId);
 await assert.rejects(()=>h.documents.upload({id:7,role:'EXECUTIVE'},row.id,{filename:'evidence.pdf',base64:pdf().bytes.toString('base64'),reason:'ZZTEST forbidden',expectedFingerprint:row.content_fingerprint}),e=>e.status===403);
 assert.equal(h.files.get(row.id).length,1);
});

test('A manual PDF cannot substitute for the required approved business-document package',async()=>{
 const h=harness('QUOTATION');
 const row=await h.outbound.repository.insertDraft({customerId:1,recipients:['customer@example.test'],cc:[],subject:'ZZTEST quote',body:'Reviewed',category:'quotation',actorId:owner.id,fingerprint:'a'.repeat(64)});
 await h.documents.upload(owner,row.id,{filename:'unverified.pdf',base64:pdf().bytes.toString('base64'),reason:'ZZTEST evidence',expectedFingerprint:row.content_fingerprint});
 const evaluation=await h.outbound.evaluate(row,owner);
 assert.equal(evaluation.passed,false);assert.ok(evaluation.results.some(g=>g.gate==='DOCUMENT_PACKAGE'&&!g.passed));assert.equal(h.sent.length,0);
});

test('Attaching approved CRM documents after a manual PDF retains the original upload once',async()=>{
 const h=harness('QUOTATION');
 const row=await h.outbound.repository.insertDraft({customerId:1,recipients:['customer@example.test'],cc:[],subject:'ZZTEST response',body:'Reviewed',category:'sales_reply',actorId:owner.id,fingerprint:'a'.repeat(64)});
 await h.documents.upload(owner,row.id,{filename:'evidence.pdf',base64:pdf().bytes.toString('base64'),reason:'ZZTEST evidence',expectedFingerprint:row.content_fingerprint});
 await h.documents.attach(owner,row.id,{...h.input(),expectedFingerprint:row.content_fingerprint});
 assert.deepEqual(h.files.get(row.id).map(f=>f.filename),['evidence.pdf','document.pdf']);
 assert.equal((await h.documents.check(owner,row)).files.length,2);assert.equal(row.status,'DRAFT');
});

test('Manual uploads enforce the combined eight-attachment limit before inserting bytes',async()=>{
 const h=harness(),d=await h.documents.prepare(owner,h.input()),row=h.drafts.get(d.draftId);
 for(let i=0;i<7;i++)await h.documents.upload(owner,row.id,{filename:`evidence-${i}.pdf`,base64:pdf().bytes.toString('base64'),reason:'ZZTEST evidence',expectedFingerprint:row.content_fingerprint});
 await assert.rejects(()=>h.documents.upload(owner,row.id,{filename:'ninth.pdf',base64:pdf().bytes.toString('base64'),reason:'ZZTEST evidence',expectedFingerprint:row.content_fingerprint}),/eight/);
 assert.equal(h.files.get(row.id).length,8);
});
test('Approval binding changes with source, PDF bytes, filename and attachment confidentiality',()=>{
 const files=pdfPackage([pdf()]),base=packageFingerprint('a',files);
 assert.notEqual(base,packageFingerprint('b',files));assert.notEqual(base,packageFingerprint('a',pdfPackage([pdf('other.pdf')])));
 assert.notEqual(base,packageFingerprint('a',pdfPackage([{...pdf(),financeOnly:true}])));
 const content={subject:'ZZTEST',body:'Reviewed',recipients:['a@example.test'],cc:[]};assert.notEqual(outboundFingerprint(content),outboundFingerprint(content,{documentBinding:base}));
});
for(const purpose of Object.keys(DOCUMENT_MAIL_TYPES))test(`${purpose}: preparation saves a draft with PDFs; it never sends`,async()=>{
 const h=harness(purpose),first=await h.documents.prepare(owner,h.input());
 assert.equal(first.status,'DRAFT');assert.equal(h.sent.length,0);assert.equal(h.drafts.size,1);assert.equal(h.files.get(first.draftId).length,1);
 const again=await h.documents.prepare(owner,h.input());assert.equal(again.draftId,first.draftId);assert.equal(again.duplicate,true);assert.equal(h.rewrites(),1);
 const row=h.drafts.get(first.draftId);assert.equal(row.status,'DRAFT');assert.equal((await h.documents.check(owner,row)).files[0].content.subarray(0,5).toString(),'%PDF-');
});
test('Independent approval sends exact saved PDFs once, and replay never sends again',async()=>{
 const h=harness(),result=await h.documents.prepare(owner,h.input()),row=h.drafts.get(result.draftId);
 await assert.rejects(()=>h.outbound.send(owner,row.id,'before',row.content_fingerprint),e=>e.code==='DRAFT_NOT_APPROVED');
 await assert.rejects(()=>h.outbound.approve(owner,row.id,'ZZTEST approve',row.content_fingerprint),e=>e.code==='INDEPENDENT_REVIEW_REQUIRED');
 await h.outbound.approve(checker,row.id,'ZZTEST independent review',row.content_fingerprint);
 await h.outbound.send(checker,row.id,'once',row.content_fingerprint);await h.outbound.send(checker,row.id,'once',row.content_fingerprint);
 assert.equal(h.sent.length,1);assert.equal(h.attempts.length,1);assert.deepEqual(h.sent[0].attachments[0].content,pdf().bytes);assert.equal(row.status,'SENT');
});
test('Source changes and recipient substitution block approved drafts before SMTP',async()=>{
 for(const change of ['source','recipient','attachment']){
  const h=harness(),d=await h.documents.prepare(owner,h.input()),row=h.drafts.get(d.draftId);await h.outbound.approve(checker,row.id,'ZZTEST approved',row.content_fingerprint);
  if(change==='source')h.source.sourceFingerprint='b'.repeat(64);
  if(change==='recipient')row.recipient_addresses=['stranger@example.test'];
  if(change==='attachment')h.files.get(row.id)[0].bytes=Buffer.from('%PDF-TAMPERED');
  await assert.rejects(()=>h.outbound.send(checker,row.id,'blocked',row.content_fingerprint));assert.equal(h.sent.length,0);
 }
});
test('Editing text retains the PDF binding and removes its approval',async()=>{
 const h=harness(),d=await h.documents.prepare(owner,h.input()),row=h.drafts.get(d.draftId);await h.outbound.approve(checker,row.id,'ZZTEST approved',row.content_fingerprint);
 await h.outbound.editDraft(owner,row.id,{recipients:row.recipient_addresses,cc:[],subject:row.subject,body:'Updated employee-reviewed message.',reason:'ZZTEST edited',expectedFingerprint:row.content_fingerprint});
 assert.equal(row.status,'DRAFT');assert.equal(row.approval_request_id,null);assert.equal((await h.documents.check(owner,row)).files.length,1);
});
test('Another department cannot prepare or open a document email',async()=>{
 const h=harness('INVOICE');await assert.rejects(()=>h.documents.prepare({id:7,role:'EXECUTIVE'},h.input()),e=>e.status===403);assert.equal(h.drafts.size,0);
});
test('Financial PDF snapshots cannot be reviewed or sent by non-Accounts staff',()=>{
 const h=harness();assert.throws(()=>h.documents.requireFiles({role:'OPERATIONS_COORDINATOR'},[{financeOnly:true}]),e=>e.status===403);h.documents.requireFiles(owner,[{financeOnly:true}]);
});
test('OpenAI failure retains the verified source facts as a visibly reviewable draft',async()=>{
 const h=harness();h.documents.standardizer={rewrite:async text=>({body:text,status:'RAW_FALLBACK'})};const result=await h.documents.prepare(owner,h.input());assert.equal(result.generationStatus,'RAW_FALLBACK');assert.ok(h.drafts.get(result.draftId).body_text.includes(h.source.facts));assert.equal(h.sent.length,0);
});
test('Preparation failure does not turn a successful business approval into a failed action',async()=>{
 const h=harness();h.documents.prepare=async()=>{throw Error('ZZTEST provider unavailable');};const result=await h.documents.afterAction(owner,'INVOICE',randomUUID());assert.equal(result.status,'REVIEW_REQUIRED');assert.equal(h.sent.length,0);assert.ok(h.events.some(e=>e.action==='DOCUMENT_PREPARATION_BLOCKED'));
});
test('SMTP attaches only bounded PDF buffers and disables file/URL resolution',async()=>{
 let delivered;const mailer=new SmtpOutboundMailer({smtpHost:'smtp.example.test',smtpFrom:'sender@example.test'},{transportFactory:()=>({sendMail:async m=>{delivered=m;return {messageId:m.messageId,accepted:['customer@example.test']};}})});
 await mailer.send({to:['customer@example.test'],subject:'ZZTEST',text:'Verified',draftId:'one',idempotencyKey:'once',attachments:[pdf()]});
 assert.equal(delivered.disableFileAccess,true);assert.equal(delivered.disableUrlAccess,true);assert.deepEqual(delivered.attachments[0].content,pdf().bytes);assert.equal(delivered.attachments[0].contentType,'application/pdf');
});
test('Missing-information replies are a constrained field request, never a commercial confirmation',async()=>{
 const body=clarificationText(['Quantity','GST number'],'ACCOUNTS');assert.match(body,/- Quantity/);assert.throws(()=>clarificationText(['Payment received'],'ACCOUNTS'));
 const service=new ReplyDraftService({db:{},outbound:{},transactions:{},audit:{}});service.context=async()=>({department:'ACCOUNTS',intake_id:'test',company_id:'test',phase:'RESPONSE',source_version:1});service.source=async()=>({bank:false,customerId:1,verifiedEmail:true,sender:'customer@example.test',version:1,row:{status:'NEW'}});service.generation=async()=>({missingFields:['Quantity','GST number']});
 const draft={id:'test',category:'missing_information',customerId:1,recipients:['customer@example.test'],body};assert.equal((await service.check(draft)).passed,true);draft.body='Payment received.';assert.equal((await service.check(draft)).passed,false);
});
test('A document reply preserves a verified original thread and refuses missing Message-ID or mailbox',async()=>{
 const original={department:'SALES',verifiedEmail:true,customerId:1,bank:false,version:1,sender:'customer@example.test',mailbox:'sales@example.test',inReplyTo:'<source@example.test>',references:'<parent@example.test>',subject:'ZZTEST quotation',row:{status:'PREPARED',quotation_id:12}};
 const service=new DocumentDraftService({outbound:{replies:{source:async()=>original,requireOwner:async()=>{}}}}),source={purpose:'QUOTATION',department:'SALES',customerId:1,quotationId:12},origin={companyId:randomUUID(),intakeId:randomUUID()};
 const result=await service.origin(owner,source,origin);assert.equal(result.messageId,original.inReplyTo);assert.equal(result.references,original.references);assert.equal(result.subject,'Re: ZZTEST quotation');
 original.inReplyTo=null;await assert.rejects(()=>service.origin(owner,source,origin),/Message-ID/);original.inReplyTo='<source@example.test>';original.mailbox='';await assert.rejects(()=>service.origin(owner,source,origin),/mailbox/);
});
test('Generated document subjects cannot inject headers or save a partial draft',async()=>{
 const h=harness();h.source.number='ZZTEST\r\nBcc: stranger@example.test';await assert.rejects(()=>h.documents.prepare(owner,h.input()),e=>e.status===422);assert.equal(h.drafts.size,0);assert.equal(h.sent.length,0);
});
