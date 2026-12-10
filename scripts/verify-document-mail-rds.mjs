import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {withAuthorizedRdsRollbackVerification} from '../test-support/transaction.js';
import {createModules} from '../src/modules/container.js';
import {getConfig} from '../src/config.js';
import {DOCUMENT_MAIL_TYPES} from '../src/modules/outbound/document-sources.js';
import {documentSettings} from '../src/purchase-documents.js';
import {documentMailFixture} from '../test-support/document-mail-fixture.js';

// Explicit RDS opt-in, uncommittable transaction, captured provider only.
// Uses an existing issued TEST invoice or approved TEST supplier document.
// No business document is issued and no external email is sent.
const tag='ZZTEST_DOCUMENT_MAIL_'+randomUUID();let checks=0,providerCalls=0,blocked=null;
const args=process.argv.slice(2);if(args.length>1||args.some(a=>a!=='--fixture-supplier'))throw new Error('Only --fixture-supplier is supported. It retains the explicit RDS rollback guard.');
const fixtureMode=args.includes('--fixture-supplier');
const pass=name=>{checks++;console.log('PASS',name);};
await withAuthorizedRdsRollbackVerification(async db=>{
 const modules=createModules({db,config:getConfig(),outboundMailer:{name:'CAPTURE_ONLY',send:async mail=>{
  assert.ok(mail.attachments.length);assert.equal(mail.attachments[0].content.subarray(0,5).toString(),'%PDF-');providerCalls++;return {messageId:'<'+tag+'@example.test>'};
 }}});await modules.ready();const {outbound}=modules.services,documents=outbound.documents;
 const owner=await db.prepare("SELECT id,role FROM users WHERE role='OWNER' AND status='ACTIVE' ORDER BY id LIMIT 1").get();assert.ok(owner);
 const checker=await modules.transactions.run(owner,tag,()=>db.prepare("INSERT INTO users(name,email,role,password_hash,must_change_password) VALUES(?,?,'OWNER','not-a-login',0) RETURNING id,role").get(tag,tag+'@example.test'));
 documents.standardizer={rewrite:async body=>({body,status:'RAW_FALLBACK',manualReviewRequired:true})};
 // Explicitly exercise a new document email; original-thread retention is
 // covered separately by source-reply and document-origin tests.
 documents.matchingOrigin=async()=>undefined;
 for(const purpose of Object.keys(DOCUMENT_MAIL_TYPES)){
  const rows=await documents.sources.candidates(owner,purpose,'');assert.ok(Array.isArray(rows));pass(purpose+' candidate query uses the real RDS schema');
 }
 const invoice=fixtureMode?null:await db.prepare("SELECT d.id FROM billing_documents d JOIN customers c ON c.id=d.customer_id JOIN crm_customer_onboarding o ON o.customer_id=c.id WHERE c.name ILIKE '%TEST%' AND d.status='ISSUED' AND o.status='APPROVED' AND NOT EXISTS(SELECT 1 FROM crm_accounts_intakes a WHERE a.invoice_document_id=d.id AND a.category='INVOICE' AND a.status<>'REJECTED') ORDER BY d.created_at DESC LIMIT 1").get();
 const supplier=fixtureMode?await documentMailFixture(db,owner,checker,tag):invoice?null:await db.prepare("SELECT id,kind FROM purchase_documents WHERE number LIKE 'TEST%' AND status IN ('APPROVED','SENT') ORDER BY id DESC LIMIT 1").get();
 if(fixtureMode)pass('Labelled supplier PO created, submitted and independently approved inside the outer rollback only');
 assert.ok(invoice||supplier,'An existing issued TEST invoice or approved TEST supplier document is required. No real source is substituted.');
 const input={purpose:invoice?'INVOICE':supplier.kind==='RFQ'?'SUPPLIER_RFQ':'SUPPLIER_PO',recordId:String(invoice?.id??supplier.id),reason:tag};
 if(supplier){
  const settings=await documentSettings(db);
  if(!settings.value.documents?.[supplier.kind]?.send){
   await assert.rejects(()=>documents.preview(owner,input),e=>e.code==='DOCUMENT_NOT_READY');
   pass('Unconfigured supplier sending is blocked before any provider call');
   blocked='Supplier document permissions are not configured. Positive sending verification requires approved settings; no defaults were invented.';
   return;
  }
 }
 const preview=await documents.preview(owner,input);assert.ok(preview.recipients.length);input.recipient=preview.recipients[0];pass('Verified TEST business document and registered recipient resolved');
 const first=await documents.prepare(owner,input),again=await documents.prepare(owner,input);assert.equal(first.draftId,again.draftId);assert.equal(again.duplicate,true);pass('Duplicate preparation reuses the same persisted draft');
 assert.equal(providerCalls,0);pass('Preparing a draft never calls the provider');
 const attachments=await documents.attachments(first.draftId);assert.equal(attachments.length,1);
 const file=await documents.file(owner,first.draftId,attachments[0].id);assert.equal(file.bytes.subarray(0,5).toString(),'%PDF-');pass('Exact persisted business-document PDF is readable and integrity checked');
 const beforeUpload=await outbound.repository.get(first.draftId);
 const upload={filename:'supporting-evidence.pdf',base64:file.bytes.toString('base64'),reason:tag,expectedFingerprint:beforeUpload.content_fingerprint};
 const saved=await documents.upload(owner,first.draftId,upload);assert.equal(saved.status,'DRAFT');
 const replay=await documents.upload(owner,first.draftId,upload);assert.equal(replay.duplicate,true);
 assert.equal((await documents.attachments(first.draftId)).length,2);assert.equal(providerCalls,0);pass('Manual upload persists once under the existing draft transaction and never sends');
 const page=await outbound.list(owner,{page:1,pageSize:100,status:'DRAFT'});assert.ok(page.data.some(d=>d.id===first.draftId));pass('Existing Outbound Draft list returns the new document draft');
 const customerId=(await outbound.repository.get(first.draftId)).customer_id;
 if(customerId)await outbound.setChecklist(owner,customerId,'invoice',true,tag);
 let state=await outbound.gateStatus(owner,first.draftId);assert.equal(state.draft.generation.status,'RAW_FALLBACK');assert.equal(state.passed,false);pass('Draft remains blocked before independent approval');
 await assert.rejects(()=>outbound.approve(owner,first.draftId,tag,state.draft.contentFingerprint),e=>e.code==='INDEPENDENT_REVIEW_REQUIRED');pass('Maker cannot approve the document email');
 await outbound.approve(checker,first.draftId,tag,state.draft.contentFingerprint);state=await outbound.gateStatus(checker,first.draftId);assert.equal(state.passed,true,JSON.stringify(state.results));pass('Verified source, registered contact, checklist, package and independent approval gates pass');
 assert.equal(state.draft.attachments.length,2);pass('Independent approval includes both the generated and manually attached PDF');
 await assert.rejects(()=>outbound.send(checker,first.draftId,'stale','0'.repeat(64)),e=>e.code==='STALE_DRAFT');assert.equal(providerCalls,0);pass('Stale Send cannot deliver a newer draft');
 const result=await outbound.send(checker,first.draftId,'captured-once',state.draft.contentFingerprint);assert.equal(result.status,'SENT');assert.equal(providerCalls,1);
 const retry=await outbound.send(checker,first.draftId,'captured-once',state.draft.contentFingerprint);assert.equal(retry.replay,true);assert.equal(providerCalls,1);pass('Captured PDF delivery and provider receipt are recorded once; replay does not resend');
 state=await outbound.gateStatus(checker,first.draftId);assert.equal(state.attempts.length,1);assert.equal(state.draft.status,'SENT');pass('Sent history and attachment metadata remain available');
 const audit=await db.prepare("SELECT action FROM audit_logs WHERE entity='OUTBOUND_DRAFT' AND record_id=? ORDER BY id").all(first.draftId);assert.ok(audit.some(a=>a.action==='DOCUMENT_DRAFT_PREPARED'));assert.ok(audit.some(a=>a.action==='SENT'));pass('Preparation, approval and sending use the existing audit log');
},{productionTransactions:true});
console.log(JSON.stringify({status:blocked?'BLOCKED':'PASS',checksPassed:checks,blocked,capturedProviderCalls:providerCalls,realEmailsSent:0,cleanup:'All verification changes rolled back.'}));
if(blocked)process.exitCode=2;
