import {conflict,forbidden,notFound,validationFailed} from '../../core/errors.js';
import {s,validate} from '../../core/schema.js';
import {fingerprint} from '../../core/runtime.js';
import {replyAdministrator,replyDepartment} from './reply-access.js';
import {outboundFingerprint} from './content-fingerprint.js';
import {normalizeReplyAddresses,replyContent} from './reply-content.js';
import {DOCUMENT_MAIL_TYPES} from './document-sources.js';
import {pdfPackage,verifyStoredPackage,attachmentManifest,packageFingerprint,manualPdfAttachment,manualAttachmentRequest} from './document-package.js';
import {makeOwnsInvoiceCopy,invoiceCopyOwnershipMessage,INVOICE_COPY_ACTIONS} from './delivery-ownership.js';

/** Approval covers text, recipients, source revision and every attached PDF.
 * Staff uploads supplement, and never substitute for, approved CRM documents. */
export class DocumentDraftService{
 constructor({db,outbound,sources,standardizer,transactions,audit,notifications}){Object.assign(this,{db,outbound,sources,standardizer,transactions,audit,notifications});}
 async context(id){return this.db.prepare('SELECT * FROM outbound_document_contexts WHERE draft_id=?').get(id);}
 async attachments(id){return this.db.prepare('SELECT id,filename,sha256,octet_length(bytes) AS size FROM outbound_draft_attachments WHERE draft_id=? ORDER BY position').all(id);}
 async files(id){return verifyStoredPackage(await this.db.prepare('SELECT filename,sha256,bytes,finance_only FROM outbound_draft_attachments WHERE draft_id=? ORDER BY position').all(id));}
 requireFiles(actor,files){if(files.some(f=>f.financeOnly)&&!['OWNER','ACCOUNTS'].includes(actor?.role))throw forbidden('Only Accounts or Owner may review or send a package containing invoice PDFs.');}
 async require(actor,department){
  this.outbound.access.require(actor,'outbound.read');
  if(replyAdministrator(actor))return;
  const staff=await this.db.prepare('SELECT id,department,role,status FROM users WHERE id=?').get(actor.id);
  if(staff?.status!=='ACTIVE'||replyDepartment(staff)!==department)throw forbidden('Only this department, Owner or authorised Admin can prepare or send this document email.');
 }
 async assertAccess(actor,id){
  const c=await this.context(id);if(!c)return null;
  await this.require(actor,c.department);
  await this.sources.access(actor,c.purpose,c.source_id);
  if(c.origin){const source=await this.outbound.replies.source(c.department,c.origin.intakeId,c.origin.companyId);await this.outbound.replies.requireOwner(actor,source);}
  return c;
 }
 async binding(id){const c=await this.context(id);if(c)return c.package_fingerprint;const files=await this.files(id);return files.length?packageFingerprint('MANUAL_PDF_ATTACHMENTS',files):null;}
 async history(actor,purpose,sourceId){
  await this.require(actor,DOCUMENT_MAIL_TYPES[purpose].department);await this.sources.access(actor,purpose,String(sourceId));
  return this.db.prepare('SELECT d.id,d.subject,d.status,d.created_at,d.updated_at FROM outbound_document_contexts c JOIN email_drafts d ON d.id=c.draft_id WHERE c.purpose=? AND c.source_id=? ORDER BY d.created_at DESC LIMIT 10').all(purpose,String(sourceId));
 }
 async upload(actor,id,input){
  validate(s.uuid(),id);
  const b=validate(manualAttachmentRequest,input);
  const file=manualPdfAttachment(b);
  await this.outbound.replies.assertAccess(actor,id);
  return this.transactions.run(actor,b.reason,async()=>{
   const row=await this.outbound.repository.lock(id);if(!row)throw notFound('Draft not found.');
   if(!['DRAFT','APPROVED'].includes(row.status))throw conflict('Attachments can only be added to unsent drafts.');
   const reply=await this.outbound.replies.context(id),context=await this.context(id);
   if(reply?.phase==='ACKNOWLEDGEMENT')throw conflict('Keep the existing receipt acknowledgement unchanged. Attach supporting documents to a reviewed response.');
   const existing=await this.files(id);this.requireFiles(actor,existing);
   // The row lock serialises retries. An exact retry creates no extra file.
   if(existing.some(f=>f.filename===file.filename&&f.sha256===file.sha256))return {draftId:id,status:row.status,duplicate:true};
   if(row.content_fingerprint!==b.expectedFingerprint)throw conflict('The draft changed. Reload before attaching a PDF.','STALE_DRAFT');
   const files=pdfPackage([...existing,file]);
   await this.db.prepare('INSERT INTO outbound_draft_attachments(draft_id,position,filename,sha256,bytes,finance_only) VALUES(?,?,?,?,?,?)').run(id,existing.length,file.filename,file.sha256,file.content,false);
   const binding=packageFingerprint(context?.source_fingerprint??'MANUAL_PDF_ATTACHMENTS',files);
   if(context)await this.db.prepare('UPDATE outbound_document_contexts SET package_fingerprint=? WHERE draft_id=?').run(binding,id);
   const content={recipients:row.recipient_addresses,cc:row.cc_addresses,subject:row.subject,body:row.body_text};
   await this.outbound.repository.updateContent(id,{...content,fingerprint:outboundFingerprint(content,{sourceVersion:reply?.source_version??null,enquiryId:row.enquiry_id,quotationId:row.quotation_id,salesOrderId:row.sales_order_id,linkedRecordVersion:row.linked_record_version??null,documentBinding:binding})},actor.id);
   await this.audit.record({actorId:actor.id,entity:'OUTBOUND_DRAFT',recordId:id,action:'MANUAL_PDF_ATTACHED',reason:b.reason,newValue:{filename:file.filename,sha256:file.sha256,size:file.size,approvalInvalidated:true}});
   await this.outbound.replies.recordActivity?.(actor,id,'REPLY_EDITED',b.reason,{attachmentAdded:true,sha256:file.sha256});
   return {draftId:id,status:'DRAFT',duplicate:false};
  });
 }
 async assertNoAutomationCopy(source){
  if(source.purpose!=='INVOICE')return;
  const request=await this.db.prepare("SELECT id FROM crm_accounts_intakes WHERE invoice_document_id=? AND customer_id=? AND category='INVOICE' AND status<>'REJECTED' AND (nullif(source->>'action','') IS NULL OR source->>'action'=ANY(?::text[])) LIMIT 1").get(source.recordId,source.customerId,INVOICE_COPY_ACTIONS);
  if(request)throw conflict(invoiceCopyOwnershipMessage,'AUTOMATION_OWNED');
 }
 async attachReply(actor,id,source,phase){
  if(phase!=='RESPONSE')return null;
  if(makeOwnsInvoiceCopy(source))return {status:'AUTOMATION_OWNED',message:invoiceCopyOwnershipMessage};
  const purpose=source.department==='SALES'&&source.row.quotation_id?'QUOTATION':source.department==='ACCOUNTS'&&source.row.invoice_document_id?'INVOICE':null;
  if(!purpose)return null;
  const recordId=String(purpose==='QUOTATION'?source.row.quotation_id:source.row.invoice_document_id);
  // Validate everything before writing a package. Unready source documents do
  // not prevent the employee's raw reply from being retained for review.
  try{await this.sources.resolve(actor,purpose,recordId,{render:false});}
  catch(error){if([403,404,409,422].includes(error.status))return {status:'REVIEW_REQUIRED',message:error.message};throw error;}
  return this.attach(actor,id,{purpose,recordId,reason:'Attach the reviewed request’s approved document',expectedFingerprint:(await this.outbound.repository.get(id)).content_fingerprint});
 }
 async preview(actor,input){
  const b=this.input(input);const source=await this.sources.resolve(actor,b.purpose,b.recordId,{render:false});await this.require(actor,source.department);
  await this.assertNoAutomationCopy(source);
  const origin=await this.origin(actor,source,b.origin??await this.matchingOrigin(source));
  if(origin&&!source.registeredEmails.includes(origin.sender))throw validationFailed('Register and verify the original sender as a contact before preparing this threaded document email.');
  return {purpose:b.purpose,number:source.number,department:source.department,sourceHref:source.href,recipients:origin?[origin.sender]:source.registeredEmails,threaded:Boolean(origin),summary:source.facts};
 }
 input(input){return validate(s.object({purpose:s.enum(Object.keys(DOCUMENT_MAIL_TYPES)),recordId:s.string({min:1,max:36}),recipient:s.email().optional(),reason:s.reason(),expectedFingerprint:s.string({pattern:/^[a-f0-9]{64}$/}).optional(),origin:s.object({companyId:s.uuid(),intakeId:s.uuid()}).optional()}),input);}
 async origin(actor,source,origin){
  if(!origin)return null;
  const original=await this.outbound.replies.source(source.department,origin.intakeId,origin.companyId);
  await this.outbound.replies.requireOwner(actor,original);
  if(source.purpose==='INVOICE'&&makeOwnsInvoiceCopy(original))throw conflict(invoiceCopyOwnershipMessage,'AUTOMATION_OWNED');
  if(!original.verifiedEmail||original.bank||original.customerId!==source.customerId||!source.customerId||['REJECTED','CANCELLED'].includes(original.row.status))throw conflict('Use a verified original request for the same customer.');
  if(!original.mailbox||!/^<[^\s<>]+@[^\s<>]+>$/.test(original.inReplyTo??''))throw conflict('The verified receiving mailbox and original email Message-ID are required to preserve this reply thread.');
  if(source.quotationId&&original.row.quotation_id!==source.quotationId||source.salesOrderId&&original.row.sales_order_id!==source.salesOrderId||source.purpose==='INVOICE'&&original.row.invoice_document_id!==source.recordId)throw conflict('The request is not linked to this commercial document.');
  if(source.purpose==='SUPPORT_UPDATE'&&!Object.values(original.row.linked_records??{}).includes(source.recordId))throw conflict('Link this reviewed support case to the request before attaching its update.');
  return {...origin,version:original.version,sender:original.sender,mailbox:original.mailbox,messageId:original.inReplyTo,references:original.references,subject:replyContent(original,'RESPONSE').subject};
 }
 async matchingOrigin(source){
  let rows=[];
  if(source.department==='SALES'&&(source.quotationId||source.salesOrderId))rows=await this.db.prepare("SELECT id,company_id FROM crm_sales_intakes WHERE customer_id=? AND (quotation_id=? OR sales_order_id=?) AND status NOT IN ('CANCELLED','REJECTED') ORDER BY received_at DESC LIMIT 2").all(source.customerId,source.quotationId,source.salesOrderId);
  if(source.purpose==='INVOICE')rows=await this.db.prepare("SELECT id,company_id FROM crm_accounts_intakes WHERE customer_id=? AND invoice_document_id=? AND status NOT IN ('CANCELLED','REJECTED') ORDER BY created_at DESC LIMIT 2").all(source.customerId,source.recordId);
  if(source.purpose==='SUPPORT_UPDATE')rows=await this.db.prepare("SELECT id,company_id FROM crm_support_intakes WHERE customer_id=? AND status<>'REJECTED' AND EXISTS(SELECT 1 FROM jsonb_each_text(linked_records) AS linked(kind,record_id) WHERE linked.kind IN ('SUPPORT','WARRANTY','RETURN') AND linked.record_id=?) ORDER BY received_at DESC LIMIT 2").all(source.customerId,source.recordId);
  // An ambiguous thread is never guessed. An employee can instead attach the
  // package to the chosen source-linked response using Attach CRM documents.
  return rows.length===1?{companyId:rows[0].company_id,intakeId:rows[0].id}:undefined;
 }
 async prepare(actor,input){
  const b=this.input(input),definition=DOCUMENT_MAIL_TYPES[b.purpose];await this.require(actor,definition.department);
  return this.transactions.run(actor,b.reason,async()=>{
   await this.db.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?,0))').get(`document-mail:${b.purpose}:${b.recordId}`);
   const source=await this.sources.resolve(actor,b.purpose,b.recordId);await this.assertNoAutomationCopy(source);const origin=await this.origin(actor,source,b.origin??await this.matchingOrigin(source));
   const recipients=normalizeReplyAddresses([b.recipient??origin?.sender??(source.registeredEmails.length===1?source.registeredEmails[0]:'')],[]).recipients;
   if(origin&&recipients[0]!==origin.sender)throw validationFailed('A threaded document reply must go to the verified original sender.');
   if(!source.registeredEmails.includes(recipients[0]))throw validationFailed('Select a registered contact for this customer or supplier.');
   const files=pdfPackage(source.files),sourceFingerprint=fingerprint({source:source.sourceFingerprint,origin}),binding=packageFingerprint(sourceFingerprint,files);
   const eventKey=fingerprint({purpose:b.purpose,id:b.recordId,sourceFingerprint,recipients});
   const existing=await this.db.prepare('SELECT draft_id FROM outbound_document_contexts WHERE event_key=?').get(eventKey);
   if(existing)return {draftId:existing.draft_id,duplicate:true,status:'DRAFT_EXISTS'};
   const generated=await this.standardizer.rewrite(source.facts,source.department);
   if(generated.status==='RAW_FALLBACK')generated.body=`Dear Customer,\n\n${source.facts}\n\nRegards\nMehta Electric Corporation — ${source.department.replaceAll('_',' ')}`;
   if(source.vendorId)generated.body=generated.body.replace(/^Dear Customer,/,'Dear Supplier,');
   const subject=validate(s.string({min:1,max:300,pattern:/^[^\r\n]+$/,trim:false}),origin?.subject??`${definition.label}: ${source.number}`);
   const body=validate(s.string({min:1,max:50000,pattern:/^[^\x00-\x08\x0b\x0c\x0e-\x1f]*$/,trim:false}),generated.body);
   const content={recipients,cc:[],subject,body};
   const row=await this.outbound.repository.insertDraft({...content,category:b.purpose.toLowerCase(),customerId:source.customerId,quotationId:source.quotationId,salesOrderId:source.salesOrderId,actorId:actor.id,fingerprint:outboundFingerprint(content,{documentBinding:binding})});
   await this.savePackage(actor,row.id,source,{binding,sourceFingerprint,eventKey,origin,generation:generated.status},files);
   await this.audit.record({actorId:actor.id,entity:'OUTBOUND_DRAFT',recordId:row.id,action:'DOCUMENT_DRAFT_PREPARED',reason:b.reason,newValue:{purpose:b.purpose,sourceId:b.recordId,attachmentHashes:files.map(f=>f.sha256),generationStatus:generated.status}});
   await this.notifications?.notify(actor.id,{type:'OUTBOUND_DRAFT',title:'Email draft prepared',message:`${definition.label} ${source.number} is saved with its PDF attachments. Review, approve and send from Outbound drafts.`,entityType:'OUTBOUND_DRAFT',entityId:row.id},'document-draft:'+row.id);
   return {draftId:row.id,status:'DRAFT',duplicate:false,generationStatus:generated.status};
  });
 }
 async savePackage(actor,id,source,{binding,sourceFingerprint,eventKey,origin,generation},files,existingCount=0){
  await this.db.prepare('INSERT INTO outbound_document_contexts(draft_id,event_key,purpose,department,source_id,source_fingerprint,package_fingerprint,source_href,generation_status,origin,created_by) VALUES(?,?,?,?,?,?,?,?,?,?::text::jsonb,?) RETURNING draft_id').get(id,eventKey,source.purpose,source.department,source.recordId,sourceFingerprint,binding,source.href,generation,origin?JSON.stringify(origin):null,actor.id);
  for(let position=existingCount;position<files.length;position++){const f=files[position];await this.db.prepare('INSERT INTO outbound_draft_attachments(draft_id,position,filename,sha256,bytes,finance_only) VALUES(?,?,?,?,?,?)').run(id,position,f.filename,f.sha256,f.content,f.financeOnly);}
 }
 async attach(actor,id,input){
  const b=this.input(input),source=await this.sources.resolve(actor,b.purpose,b.recordId);await this.require(actor,source.department);
  await this.assertNoAutomationCopy(source);
  await this.outbound.replies.assertAccess(actor,id);
  return this.transactions.run(actor,b.reason,async()=>{
   const row=await this.outbound.repository.lock(id);if(!row)throw notFound('Draft not found.');
   if(b.expectedFingerprint!==row.content_fingerprint)throw conflict('The draft changed. Reload before attaching documents.','STALE_DRAFT');
   if(!['DRAFT','APPROVED'].includes(row.status))throw conflict('Only unsent drafts can have their document package prepared.');
   if(await this.context(id))throw conflict('This draft already has a document package. Reject the obsolete draft and prepare a new reviewed document email if its source has changed.');
   const c=await this.outbound.replies.context(id);
   if(c?.phase==='ACKNOWLEDGEMENT')throw conflict('Receipt acknowledgements must not contain commercial attachments.');
   if(row.message_category==='missing_information')throw conflict('A missing-information request contains no commercial PDFs. Prepare the approved document email separately.');
   if(row.customer_id!==source.customerId||c&&c.department!==source.department)throw conflict('Attach only documents for this draft’s department and customer.');
   if(source.vendorId)throw conflict('Prepare supplier emails from the supplier document; do not attach them to customer replies.');
   const origin=c?await this.origin(actor,source,{companyId:c.company_id,intakeId:c.intake_id}):null;
   const existing=await this.files(id);this.requireFiles(actor,existing);
   const files=pdfPackage([...existing,...source.files]),sourceFingerprint=fingerprint({source:source.sourceFingerprint,origin}),binding=packageFingerprint(sourceFingerprint,files);
   const eventKey=fingerprint({draftId:id,purpose:b.purpose,sourceId:b.recordId});
   await this.savePackage(actor,id,source,{binding,sourceFingerprint,eventKey,origin,generation:'EXISTING_REVIEWED_TEXT'},files,existing.length);
   const content={recipients:row.recipient_addresses,cc:row.cc_addresses,subject:row.subject,body:row.body_text};
   await this.outbound.repository.updateContent(id,{...content,fingerprint:outboundFingerprint(content,{sourceVersion:c?.source_version??null,enquiryId:row.enquiry_id,quotationId:row.quotation_id,salesOrderId:row.sales_order_id,linkedRecordVersion:row.linked_record_version??null,documentBinding:binding})},actor.id);
   await this.audit.record({actorId:actor.id,entity:'OUTBOUND_DRAFT',recordId:id,action:'DOCUMENTS_ATTACHED',reason:b.reason,newValue:{purpose:b.purpose,sourceId:b.recordId,attachmentHashes:files.map(f=>f.sha256)}});
   return {draftId:id,status:'DRAFT',attachments:attachmentManifest(files)};
  });
 }
 async rewrite(actor,id,text,reason){
  const c=await this.assertAccess(actor,id);if(!c)throw notFound('Document email context not found.');
  const generated=await this.standardizer.rewrite(text,c.department);
  await this.outbound.replies.markGeneration(actor,id,text,generated,reason);
  await this.db.prepare('UPDATE outbound_document_contexts SET generation_status=? WHERE draft_id=?').run(generated.status,id);
  return generated.body;
 }
 async check(actor,row){
  const c=await this.context(row.id);
  if(!c){
   const files=await this.files(row.id);if(!files.length)return null;
   await this.outbound.replies.assertAccess(actor,row.id);this.requireFiles(actor,files);
   const reply=await this.outbound.replies.context(row.id);
   if(reply?.phase==='ACKNOWLEDGEMENT')throw conflict('Receipt acknowledgements must not contain attachments.');
   const content={recipients:row.recipient_addresses,cc:row.cc_addresses,subject:row.subject,body:row.body_text};
   const binding=packageFingerprint('MANUAL_PDF_ATTACHMENTS',files);
   if(outboundFingerprint(content,{sourceVersion:reply?.source_version??null,enquiryId:row.enquiry_id,quotationId:row.quotation_id,salesOrderId:row.sales_order_id,linkedRecordVersion:row.linked_record_version??null,documentBinding:binding})!==row.content_fingerprint)throw conflict('Attachments changed. Review and approve this draft again.','ATTACHMENT_CHANGED');
   return {files};
  }
  await this.assertAccess(actor,row.id);
  const source=await this.sources.resolve(actor,c.purpose,c.source_id,{render:false});
  await this.assertNoAutomationCopy(source);
  const origin=await this.origin(actor,source,c.origin??undefined),current=fingerprint({source:source.sourceFingerprint,origin});
  if(current!==c.source_fingerprint)throw conflict('Source details, approvals or registered contacts changed. Prepare a new draft and approve it again.','DOCUMENT_CHANGED');
  const files=await this.files(row.id);
  this.requireFiles(actor,files);
  if(packageFingerprint(c.source_fingerprint,files)!==c.package_fingerprint)throw conflict('The approved PDF package changed.','ATTACHMENT_CHANGED');
  const content={recipients:row.recipient_addresses,cc:row.cc_addresses,subject:row.subject,body:row.body_text},reply=await this.outbound.replies.context(row.id);
  if(outboundFingerprint(content,{sourceVersion:reply?.source_version??null,enquiryId:row.enquiry_id,quotationId:row.quotation_id,salesOrderId:row.sales_order_id,linkedRecordVersion:row.linked_record_version??null,documentBinding:c.package_fingerprint})!==row.content_fingerprint)throw conflict('Draft content or its attachment binding changed. Review and approve again.');
  if([...content.recipients,...content.cc].some(r=>!source.registeredEmails.includes(r)))throw conflict('All recipients must belong to the document’s registered customer or supplier.');
  if(origin&&(content.recipients.length!==1||content.recipients[0]!==origin.sender||content.cc.length||content.subject!==origin.subject))throw conflict('Keep the original sender, reply subject and thread for this document response.');
  return {source,context:c,files};
 }
 async file(actor,id,fileId){
  validate(s.uuid(),id);validate(s.uuid(),fileId);await this.outbound.replies.assertAccess(actor,id);
  const row=await this.outbound.repository.get(id);if(!row)throw notFound('Draft not found.');await this.assertAccess(actor,id);
  const metadata=await this.attachments(id),index=metadata.findIndex(f=>f.id===fileId);if(index<0)throw notFound('Attachment not found in this draft.');
  const file=(await this.files(id))[index];
  this.requireFiles(actor,[file]);
  await this.audit.record({actorId:actor.id,entity:'OUTBOUND_DRAFT',recordId:id,action:'ATTACHMENT_PREVIEW',newValue:{attachmentId:fileId,sha256:file.sha256}});
  return {bytes:file.content,filename:file.filename};
 }
 async recordSent(actor,id,providerMessageId){
  const c=await this.context(id);if(!c)return;
  const entities={QUOTATION:'QUOTATION',SALES_ORDER:'SALES_ORDER_WORKFLOW',SUPPLIER_RFQ:'PURCHASE_DOCUMENT',SUPPLIER_PO:'PURCHASE_DOCUMENT',DISPATCH:'SHIPMENT',INVOICE:'BILLING_DOCUMENT',PAYMENT_REMINDER:'COLLECTIONS',PAYMENT_CONFIRMATION:'COLLECTIONS',SUPPORT_UPDATE:'CRM_OPERATION'};
  const detail={draftId:id,providerMessageId,purpose:c.purpose};
  await this.audit.record({actorId:actor.id,entity:entities[c.purpose],recordId:c.source_id,action:'DOCUMENT_EMAIL_SENT',newValue:detail,reason:'Employee-approved document email accepted by provider'});
  if(c.origin){
   const prefix={SALES:'sales',OPERATIONS:'operations',ACCOUNTS:'accounts',CUSTOMER_SUPPORT:'support'}[c.department];
   await this.db.prepare("SELECT set_config(?, 'authorized',true)").get(`mehta.${prefix}_intake_write`);
   const columns=c.department==='SALES'?'intake_id,company_id,action,actor_id,reason,detail':'intake_id,action,actor_id,reason,detail';
   const values=[c.origin.intakeId,...(c.department==='SALES'?[c.origin.companyId]:[]),'REPLY_SENT',actor.id,'Approved document email accepted by provider',JSON.stringify(detail)];
   await this.db.prepare(`INSERT INTO crm_${prefix}_intake_events(${columns}) VALUES(${values.map((_,i)=>i===values.length-1?'?::text::jsonb':'?').join(',')})`).run(...values);
  }
 }
 async finishBusinessEvent(actor,id){
  const context=await this.context(id);if(!context)return null;
  try{
   await this.transactions.run(actor,'Record document delivery in its business workflow',async()=>{
    await this.check(actor,await this.outbound.repository.get(id));
    await this.sources.markSent?.(actor,context);
   });
   return {status:'RECORDED'};
  }catch{
   // The provider receipt is already committed. A source status failure must
   // never erase it or make the user resend the email.
   await this.audit.record({actorId:actor.id,entity:'OUTBOUND_DRAFT',recordId:id,action:'BUSINESS_STATUS_REVIEW_REQUIRED',newValue:{purpose:context.purpose,sourceId:context.source_id},reason:'Email accepted by provider; source status needs review'}).catch(()=>{});
   return {status:'REVIEW_REQUIRED',message:'The email was sent. Its business-record status needs review; do not resend it.'};
  }
 }
 /** Failed preparation is visible; it never rolls back a successful business
  * approval and never calls SMTP. Staff can resolve the reason and prepare again. */
 async afterAction(actor,purpose,id){
  try{return await this.prepare(actor,{purpose,recordId:String(id),reason:'Prepare email after approved business event'});}
  catch(error){
   if(error.code==='AUTOMATION_OWNED')return {status:'AUTOMATION_OWNED',message:error.message};
   const message=[403,404,409,422,503].includes(error.status)?error.message:'Email preparation could not finish. Open Outbound drafts and prepare the verified document again.';
   await this.audit.record({actorId:actor.id,entity:'OUTBOUND_DRAFT',recordId:String(id),action:'DOCUMENT_PREPARATION_BLOCKED',newValue:{purpose,status:error.status??500},reason:'Business action succeeded; email preparation needs review'}).catch(()=>{});
   await this.notifications?.notify(actor.id,{type:'OUTBOUND_PREPARATION',title:'Business action saved — email needs review',message,entityType:'OUTBOUND_PREPARATION',entityId:String(id)},`document-review:${purpose}:${id}`).catch(()=>{});
   return {status:'REVIEW_REQUIRED',message};
  }
 }
}
