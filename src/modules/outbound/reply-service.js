import {s,validate} from '../../core/schema.js';
import {conflict,forbidden,notFound} from '../../core/errors.js';
import {hasPermission} from '../../rbac.js';
import {fingerprint} from '../../core/runtime.js';
import {replyContent,replyWorkflow,DEPARTMENTS,PHASES,clarificationText,REPLY_KINDS} from './reply-content.js';
import {customerPoCorrection} from './po-correction.js';
import {outboundFingerprint} from './content-fingerprint.js';
import {requireQuotationApproval} from '../../quotation-workflow.js';
import {assignedReplyMember,replyAdministrator,replyDepartment} from './reply-access.js';
import {ReplyStandardizer} from './reply-standardizer.js';
import {initialReplyOwner,replyOwnershipBlock,makeOwnsInvoiceCopy} from './delivery-ownership.js';

const definitions={
 SALES:{table:'crm_sales_intakes',time:'received_at',permission:'sales_intake.read',path:'/incoming-requests?requestId='},
 OPERATIONS:{table:'crm_operations_intakes',time:'created_at',permission:'operations.read',path:'/operations/requests?operationRequestId='},
 ACCOUNTS:{table:'crm_accounts_intakes',time:'created_at',permission:'collections.read',path:'/accounts/incoming?requestId='},
 CUSTOMER_SUPPORT:{table:'crm_support_intakes',time:'received_at',permission:'operations.read',path:'/support/incoming?requestId='}
};
export class ReplyDraftService {
 constructor({db,outbound,transactions,audit,operationsFacts,quotationApproval,standardizer=new ReplyStandardizer()}){Object.assign(this,{db,outbound,transactions,audit,operationsFacts,standardizer});this.quotationApproval=quotationApproval??(id=>requireQuotationApproval(db,id));}
 async source(department,id,companyId){
  validate(s.enum(DEPARTMENTS),department);validate(s.uuid(),id);validate(s.uuid(),companyId);
  const definition=definitions[department];
  const row=await this.db.prepare(`SELECT * FROM ${definition.table} WHERE id=? AND company_id=?`).get(id,companyId);
  if(!row)throw notFound('Source request not found in this company.');
  const n=row.normalized,raw=row.original_payload??row.payload??{},source=row.source??{};
  const emailId=department==='SALES'?n?.provenance?.reference:row.email_message_id;
  const email=/^[a-f0-9-]{36}$/i.test(emailId||'')?await this.db.prepare('SELECT e.sender_address,e.parsed_headers,a.mailbox_address FROM email_messages e JOIN email_accounts a ON a.id=e.email_account_id WHERE e.id=?').get(emailId):null;
  const subject=email?.parsed_headers?.subject??email?.parsed_headers?.Subject??source.subject??raw.source?.subject??n?.header?.poNumber??'Your enquiry';
  const sender=String(email?.sender_address??source.sender??n?.header?.email??'').toLowerCase();
  const mailbox=String(email?.mailbox_address??n?.source?.mailbox??'').toLowerCase();
  const headers=email?.parsed_headers||{},messageId=headers['Message-ID']??headers['message-id']??headers.messageId;
  const excluded=await this.excluded(sender);
  const bank=excluded||raw.department==='BANK'||raw.exclusion?.type==='BANK'||raw.exclusion?.is_bank===true;
  const references=headers.References??headers.references??'';
  return {row,department,id,companyId,definition,emailId,customerId:row.customer_id,sender,mailbox,subject,reference:n?.header?.poNumber??source.poNumbers?.join(', ')??source.invoiceNumbers?.join(', ')??'',version:row.version,bank,verifiedEmail:Boolean(email),inReplyTo:typeof messageId==='string'?messageId:null,references:typeof references==='string'?references:null,href:definition.path+id};
 }
 async excluded(address){return Boolean(await this.db.prepare('SELECT address FROM outbound_recipient_exclusions WHERE address=? AND active').get(address));}
 async exclusions(actor){this.outbound.access.require(actor,'outbound.checklist.manage');if(actor.role!=='OWNER')throw forbidden('Only the Owner manages excluded recipients.');return this.db.prepare('SELECT address,reason,active,updated_at FROM outbound_recipient_exclusions ORDER BY address').all();}
 async setExclusion(actor,{address,active,reason}){
  await this.exclusions(actor);address=validate(s.email(),address).toLowerCase();validate(s.bool(),active);validate(s.reason(),reason);
  return this.transactions.run(actor,reason,async()=>{
   await this.db.prepare('INSERT INTO outbound_recipient_exclusions(address,reason,active,created_by,updated_by) VALUES(?,?,?,?,?) ON CONFLICT(address) DO UPDATE SET reason=EXCLUDED.reason,active=EXCLUDED.active,updated_by=EXCLUDED.updated_by,updated_at=now()').all(address,reason,active,actor.id,actor.id);
   await this.audit.record({actorId:actor.id,entity:'OUTBOUND_RECIPIENT_EXCLUSION',recordId:address,action:active?'BLOCK':'UNBLOCK',newValue:{active},reason});
   return {address,active};
  });
 }
 require(actor,department){if(!actor?.id||!hasPermission(actor,'outbound.read')||!replyAdministrator(actor)&&!hasPermission(actor,definitions[department]?.permission))throw forbidden('Reply access to this department is required.');}
 async requireOwner(actor,source){
  if(replyAdministrator(actor))return;
  const staff=await this.db.prepare('SELECT id,role,department,status FROM users WHERE id=?').get(actor.id);
  if(!assignedReplyMember(staff,source))throw forbidden('Only an assigned member of this department, the Owner or an authorised Admin may act on this reply.');
 }
 async sources(actor,department,companyId){
  validate(s.enum(DEPARTMENTS),department);validate(s.uuid(),companyId);this.require(actor,department);
  const d=definitions[department];
  const supervisor=replyAdministrator(actor);
  if(!supervisor){const staff=await this.db.prepare('SELECT id,role,department,status FROM users WHERE id=?').get(actor.id);if(staff?.status!=='ACTIVE'||replyDepartment(staff)!==department)return [];}
  const label=department==='SALES'?"coalesce(i.normalized->'header'->>'poNumber',i.message_type)":"i.source->>'subject'";
  const ownershipFields=department==='SALES'?'NULL::text AS category,NULL::text AS reply_action,i.sales_order_id AS correction_order_id':`${department==='OPERATIONS'?'i.kind AS category':'i.category'},i.source->>'action' AS reply_action,NULL::integer AS correction_order_id`;
  const rows=await this.db.prepare(`SELECT i.id,i.customer_id,i.status,i.version,${ownershipFields},${label} AS reference,c.name AS customer_name FROM ${d.table} i LEFT JOIN customers c ON c.id=i.customer_id WHERE i.company_id=? AND (? OR i.assigned_to=? ${department==='SALES'?'':'OR i.backup_owner_id=?'}) ORDER BY i.${d.time} DESC,i.id LIMIT 100`).all(companyId,supervisor,actor.id,...(department==='SALES'?[]:[actor.id]));
  // Source details are revalidated when generating a reply; this list exposes no email bodies.
  return rows.map(({reply_action,...row})=>({...row,initialReplyOwner:initialReplyOwner({department,row:{...row,source:{action:reply_action}}})}));
 }
 async create(actor,{department,intakeId,companyId,phase='ACKNOWLEDGEMENT',proposal,standardize=false,kind='STANDARD',missingFields,reason='Prepare reply draft from received request'},internal=false){
  validate(s.enum(DEPARTMENTS),department);validate(s.enum(PHASES),phase);validate(s.reason(),reason);
  if(!internal)this.require(actor,department);
  validate(s.enum(REPLY_KINDS),kind);
  const correction=kind==='PO_CORRECTION',missing=kind==='MISSING_INFORMATION'||correction;
  if(missing&&!correction)proposal=clarificationText(missingFields,department);
  if(standardize&&(internal||phase!=='RESPONSE'||!correction&&(typeof proposal!=='string'||!proposal.trim())))throw conflict('Write a manual response before generating its draft.');
  if(missing&&(internal||phase!=='RESPONSE'||!standardize))throw conflict('A missing-information request needs an employee-written response for review.');
  return this.transactions.run(actor,reason,async()=>{
   await this.db.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?,0))').get(`reply:${companyId}:${department}:${intakeId}:${phase}`);
   const source=await this.source(department,intakeId,companyId);
   if(!internal)await this.requireOwner(actor,source);
   if(source.bank)return {status:'IGNORED',draftId:null,blockedBy:['Bank/excluded addresses never receive a draft or reply.']};
   const ownershipBlock=replyOwnershipBlock(source,phase,{manual:standardize});
   if(ownershipBlock)return {status:'AUTOMATION_OWNED',draftId:null,blockedBy:[ownershipBlock]};
   let correctionData;
   if(correction){
    if(!hasPermission(actor,'orders.read')||!hasPermission(actor,'quotations.read'))throw forbidden('Order and quotation read access is required for a PO correction.');
    correctionData=await this.poCorrection(source);proposal=correctionData.body;
   }
   const existing=await this.db.prepare('SELECT draft_id FROM outbound_reply_contexts WHERE company_id=? AND department=? AND intake_id=? AND phase=?').get(companyId,department,intakeId,phase);
   if(existing){
    if(standardize&&(await this.generation(existing.draft_id))?.inputHash!==fingerprint(proposal))throw conflict('A response draft already exists. Open Edit reply to revise it; the new text has not overwritten it.');
    return {status:'DRAFT_EXISTS',draftId:existing.draft_id,duplicate:true};
   }
   const blockers=[];
   if(!source.customerId)blockers.push('Match the source request to an existing customer first.');
   if(!source.verifiedEmail||!source.mailbox)blockers.push('The original receiving mailbox and sender must be verified from the saved email.');
   if(!source.sender)blockers.push('The source email sender is missing.');
   if(blockers.length)return {status:'REVIEW_REQUIRED',draftId:null,blockedBy:blockers};
   // A proposal can arrive before customer matching. Retain that generated text
   // when staff finish matching and prepare the draft later.
   const retained=proposal===undefined?await this.db.prepare('SELECT id,body_text FROM outbound_reply_proposals WHERE company_id=? AND department=? AND email_message_id=? AND phase=?').get(companyId,department,source.emailId,phase):null;
   const originalContent=replyContent(source,phase,proposal??retained?.body_text);
   const generation=missing?{body:proposal,status:'CLARIFICATION_TEMPLATE',manualReviewRequired:true,...(correction?{poCorrection:{orderId:source.row.sales_order_id,fingerprint:correctionData.fingerprint}}:{missingFields})}:standardize?await this.standardizer.rewrite(proposal,department):null;
   const content=generation?{...originalContent,body:generation.body}:originalContent;
   const linkedRecordVersion=!missing&&phase==='RESPONSE'&&source.row.quotation_id?await this.quotationVersion(source.row.quotation_id):null;
   const draft=await this.outbound.createDraft(actor,{...content,customerId:source.customerId,workflowKey:replyWorkflow(department),category:missing?'missing_information':replyWorkflow(department),recipients:[source.sender],enquiryId:source.row.enquiry_id??undefined,quotationId:!missing&&phase==='RESPONSE'?source.row.quotation_id??undefined:undefined,salesOrderId:!missing&&phase==='RESPONSE'?source.row.sales_order_id??undefined:undefined,linkedRecordVersion,sourceVersion:source.version});
   await this.db.prepare('INSERT INTO outbound_reply_contexts(draft_id,company_id,department,intake_id,phase,source_version,source_mailbox,source_message_id,source_href,created_by) VALUES(?,?,?,?,?,?,?,?,?,?)').all(draft.id,companyId,department,intakeId,phase,source.version,source.mailbox,source.inReplyTo,source.href,actor.id);
   if(retained)await this.db.prepare('UPDATE outbound_reply_proposals SET draft_id=? WHERE id=? AND draft_id IS NULL').run(draft.id,retained.id);
   await this.audit.record({actorId:actor.id,entity:'OUTBOUND_DRAFT',recordId:draft.id,action:'SOURCE_LINKED',newValue:{department,intakeId,phase,companyId,sourceVersion:source.version},reason});
   if(generation)await this.markGeneration(actor,draft.id,proposal,generation,reason);
   const documents=internal||missing?null:await this.outbound.documents?.attachReply(actor,draft.id,source,phase);
   return {status:'DRAFT',draftId:draft.id,duplicate:false,...(documents?{documents}:{}),...(generation?{generation:{...generation,body:undefined}}:{})};
  });
 }
 async poCorrection(source){
  if(source.department!=='SALES'||source.row.message_type!=='CUSTOMER_PO'||!source.row.sales_order_id)throw conflict('Link this customer PO request to its existing sales order before requesting a correction.','PO_CORRECTION_SOURCE_REQUIRED');
  const order=await this.db.prepare('SELECT status,public_snapshot,source_quote_snapshot,source_quote_version,customer_id FROM crm_order_workflows WHERE sales_order_id=?').get(source.row.sales_order_id);
  if(!order||['CANCELLED','REJECTED'].includes(order.status)||order.customer_id!==source.customerId||order.public_snapshot?.companyId!==source.companyId)throw conflict('The linked active PO must belong to this customer and company.');
  if(!Array.isArray(order.public_snapshot?.lines)||!Array.isArray(order.source_quote_snapshot?.lines))throw conflict('Review the saved PO and quotation item snapshots before requesting a correction.');
  const id=order.public_snapshot.quotationId;if(!id||!order.source_quote_snapshot)throw conflict('Link the existing approved quotation before preparing a PO correction.');
  const quote=await this.db.prepare("SELECT w.status,w.version,q.customer_id,w.public_snapshot->>'companyId' AS company_id FROM crm_quotation_workflows w JOIN quotations q ON q.id=w.quotation_id WHERE w.quotation_id=? AND NOT q.is_deleted").get(id);
  if(!quote||!['APPROVED','SENT','WON','ACCEPTED'].includes(quote.status)||quote.customer_id!==source.customerId||quote.company_id!==source.companyId||quote.version!==order.source_quote_version)throw conflict('Refresh the PO against the current approved quotation before requesting a correction.','PO_CORRECTION_QUOTATION_CHANGED');
  return customerPoCorrection(order.public_snapshot,order.source_quote_snapshot);
 }
 async context(draftId){return this.db.prepare("SELECT x.*,EXISTS(SELECT 1 FROM audit_logs a WHERE a.entity='OUTBOUND_DRAFT' AND a.record_id=x.draft_id::text AND a.action='MANUAL_REPLY_GENERATED') AS manual FROM outbound_reply_contexts x WHERE x.draft_id=?").get(draftId);}
 async quotationVersion(quotationId){return (await this.db.prepare('SELECT version FROM crm_quotation_workflows WHERE quotation_id=?').get(quotationId))?.version??null;}
 async itemIds(draftId){
  const c=await this.context(draftId);if(!c)return [];
  const source=await this.source(c.department,c.intake_id,c.company_id);
  // Receipt-only drafts do not claim an approved quotation, but the original
  // request's matched products must still honour manual-response exclusions.
  return this.outbound.repository.itemIds({enquiryId:source.row.enquiry_id,quotationId:source.row.quotation_id,salesOrderId:source.row.sales_order_id});
 }
 async assertAccess(actor,draftId){const c=await this.context(draftId);if(c){this.require(actor,c.department);await this.requireOwner(actor,await this.source(c.department,c.intake_id,c.company_id));}else if(!await this.outbound.documents?.assertAccess(actor,draftId)&&!replyAdministrator(actor))throw forbidden('A reply without a verified department is restricted to Owner or authorised Admin.');return c;}
 async generation(draftId){
  const row=await this.db.prepare("SELECT new_value FROM audit_logs WHERE entity='OUTBOUND_DRAFT' AND record_id=? AND action='MANUAL_REPLY_GENERATED' ORDER BY id DESC LIMIT 1").get(draftId);
  return row?JSON.parse(row.new_value):null;
 }
 async markGeneration(actor,draftId,raw,generation,reason){
  await this.audit.record({actorId:actor.id,entity:'OUTBOUND_DRAFT',recordId:draftId,action:'MANUAL_REPLY_GENERATED',newValue:{...generation,body:undefined,inputHash:fingerprint(raw),outputHash:fingerprint(generation.body)},reason});
  await this.recordActivity(actor,draftId,'REPLY_TYPED',reason,{generationStatus:generation.status});
 }
 async rewriteExisting(actor,draftId,body,reason){
  const c=await this.assertAccess(actor,draftId);if(c?.phase!=='RESPONSE')throw conflict('Only a manually written response can be standardised. The acknowledgement is unchanged.');
  const generation=await this.standardizer.rewrite(body,c.department);
  await this.markGeneration(actor,draftId,body,generation,reason);
  return generation.body;
 }
 async selfApprovalAllowed(draftId){const c=await this.context(draftId),d=c?await this.outbound.repository.get(draftId):null;return c?.phase==='RESPONSE'&&c.manual===true&&d?.message_category!=='missing_information';}
 async thread(draftId){const c=await this.context(draftId);return c?this.source(c.department,c.intake_id,c.company_id):null;}
 async assertManualRecipients(draftId,content,context,source){
  const c=context??await this.context(draftId);
  if(c?.phase!=='RESPONSE'||c.manual!==true)return;
  source??=await this.source(c.department,c.intake_id,c.company_id);
  if(content.recipients.length!==1||content.recipients[0]!==source.sender||(content.cc??[]).length||content.subject!==replyContent(source,'RESPONSE').subject)throw conflict('Keep the original sender, reply subject and email thread for this department response.');
 }
 async recordActivity(actor,draftId,action,reason,detail={}){
  const c=await this.context(draftId);if(c?.phase!=='RESPONSE'||c.manual!==true)return;
  const prefix={SALES:'sales',OPERATIONS:'operations',ACCOUNTS:'accounts',CUSTOMER_SUPPORT:'support'}[c.department];
  await this.db.prepare("SELECT set_config(?, 'authorized',true)").get(`mehta.${prefix}_intake_write`);
  const columns=c.department==='SALES'?'intake_id,company_id,action,actor_id,reason,detail':'intake_id,action,actor_id,reason,detail';
  const values=[c.intake_id,...(c.department==='SALES'?[c.company_id]:[]),action,actor.id,reason,JSON.stringify({draftId,...detail})];
  await this.db.prepare(`INSERT INTO crm_${prefix}_intake_events(${columns}) VALUES(${values.map((_,i)=>i===values.length-1?'?::text::jsonb':'?').join(',')})`).run(...values);
  if(c.department==='SALES'){
   const enquiry=await this.db.prepare('SELECT enquiry_id FROM crm_sales_intakes WHERE id=? AND company_id=?').get(c.intake_id,c.company_id);
   if(enquiry?.enquiry_id)await this.audit.record({actorId:actor.id,entity:'ENQUIRY',recordId:enquiry.enquiry_id,action,newValue:{draftId,intakeId:c.intake_id,...detail},reason});
  }
 }
 async capture(actor,department,intakeId,companyId){
  return this.transactions.run(actor,'Capture source-linked reply drafts',async()=>{
  const source=await this.source(department,intakeId,companyId);
  if(source.bank)return [{status:'IGNORED',draftId:null}];
  const proposals=source.verifiedEmail?await this.db.prepare('SELECT * FROM outbound_reply_proposals WHERE company_id=? AND department=? AND email_message_id=?').all(companyId,department,source.emailId):[];
  const results=[];
  for(const phase of PHASES){
   const proposal=proposals.find(p=>p.phase===phase);
   if(phase==='RESPONSE'&&!proposal)continue;
   const result=await this.create(actor,{department,intakeId,companyId,phase,proposal:proposal?.body_text},true);results.push(result);
   if(proposal&&result.draftId)await this.db.prepare('UPDATE outbound_reply_proposals SET draft_id=? WHERE id=? AND draft_id IS NULL').run(result.draftId,proposal.id);
  }
  return results;
  });
 }
 async propose(principal,input){
  if(principal?.kind!=='AUTOMATION_SERVICE'||principal.scope!=='automation.write.drafts')throw forbidden('A scoped reply-draft service credential is required.');
  const department=validate(s.enum(DEPARTMENTS),input.department),companyId=validate(s.uuid(),principal.companyId),emailId=validate(s.uuid(),input.emailMessageId),phase=validate(s.enum(PHASES),input.phase);
  const {body}=replyContent({department,subject:''},phase,input.body);
  const actor={id:principal.ownerId};
  return this.transactions.run(actor,'Retain generated reply for employee review',async()=>{
   await this.db.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?,0))').get(`reply-proposal:${companyId}:${department}:${emailId}:${phase}`);
   const email=await this.db.prepare('SELECT sender_address FROM email_messages WHERE id=?').get(emailId);if(!email)throw notFound('Original email not found.');
   if(await this.excluded(email.sender_address))return {status:'IGNORED',draftId:null};
   const hash=fingerprint(body),existing=await this.db.prepare('SELECT * FROM outbound_reply_proposals WHERE company_id=? AND department=? AND email_message_id=? AND phase=?').get(companyId,department,emailId,phase);
   if(existing&&existing.content_hash!==hash)throw conflict('A different reply already exists for this source and phase. Revise the retained draft through the CRM.');
   const proposal=existing??await this.db.prepare('INSERT INTO outbound_reply_proposals(company_id,department,email_message_id,phase,body_text,content_hash,created_by) VALUES(?,?,?,?,?,?,?) RETURNING *').get(companyId,department,emailId,phase,body,hash,actor.id);
   const d=definitions[department];
   const source=await this.db.prepare(`SELECT id FROM ${d.table} WHERE company_id=? AND ${department==='SALES'?"normalized->'provenance'->>'reference'=?":'email_message_id=?'}`).get(companyId,emailId);
   const generated=source?await this.create(actor,{department,companyId,intakeId:source.id,phase,proposal:body},true):null;
   if(generated?.draftId)await this.db.prepare('UPDATE outbound_reply_proposals SET draft_id=? WHERE id=?').run(generated.draftId,proposal.id);
   await this.audit.record({actorId:actor.id,entity:'OUTBOUND_DRAFT',recordId:proposal.id,action:'PROPOSAL_RETAINED',newValue:{department,companyId,emailMessageId:emailId,phase,draftId:generated?.draftId??null},reason:'Generated text retained for employee review; no message sent.'});
   return {status:generated?.draftId?'DRAFT':'REVIEW_REQUIRED',draftId:generated?.draftId??null,proposalId:proposal.id,duplicate:Boolean(existing),requiresReview:true};
  });
 }
 async check(draft){
  const c=await this.context(draft.id);if(!c)return {passed:true,message:'Manually prepared draft; normal customer and approval checks apply.'};
  const source=await this.source(c.department,c.intake_id,c.company_id);
  const ownershipBlock=replyOwnershipBlock({...source,department:c.department},c.phase,{manual:c.manual===true});
  if(ownershipBlock)return {passed:false,message:ownershipBlock};
  if(source.bank)return {passed:false,message:'This source is a bank or excluded address.'};
  if(c.phase==='RESPONSE'&&c.manual===true){
   if(!/^<[^\s<>]+@[^\s<>]+>$/.test(c.source_message_id??'')||c.source_message_id!==source.inReplyTo)return {passed:false,message:'The original email Message-ID is required to preserve its reply thread.'};
   try{await this.assertManualRecipients(draft.id,draft,c,source);}catch{return {passed:false,message:'Restore the original sender and reply subject before sending.'};}
  }
  if(source.customerId!==draft.customerId||!source.verifiedEmail)return {passed:false,message:'Recheck the source customer and original email identity.'};
  if(!draft.recipients.includes(source.sender))return {passed:false,message:'The reply must include the verified original sender.'};
  if(source.version!==c.source_version)return {passed:false,message:'The source request changed. Refresh its link, review the text and approve again.'};
  if(['CANCELLED','REJECTED'].includes(source.row.status))return {passed:false,message:'The source request is cancelled or rejected.'};
  if(draft.category==='missing_information'){
   const generation=await this.generation(draft.id);
   if(generation?.poCorrection){
    let current;try{current=await this.poCorrection(source);}catch{return {passed:false,message:'Recheck the linked PO and current approved quotation before sending this correction request.'};}
    const passed=generation.poCorrection.orderId===source.row.sales_order_id&&generation.poCorrection.fingerprint===current.fingerprint&&draft.body===current.body;
    return {passed,message:passed?'Exact saved PO correction request; independent approval is required.':'The PO comparison changed or the template was edited. Refresh the source and approve the corrected draft again.'};
   }
   let expected;try{expected=clarificationText(generation?.missingFields,c.department);}catch{return {passed:false,message:'Select the missing fields before preparing a clarification.'};}
   return {passed:draft.body===expected,message:draft.body===expected?'Clarification template only; no commercial, stock, payment or warranty decision is confirmed.':'A clarification must retain its verified missing-field template; free-text commercial replies need full source review.'};
  }
  if(c.phase==='RESPONSE'){
   if(this.outbound?.documents&&(c.department==='SALES'&&source.row.quotation_id||c.department==='ACCOUNTS'&&source.row.invoice_document_id&&!makeOwnsInvoiceCopy(source))&&!await this.outbound.documents.context(draft.id))return {passed:false,message:'Attach the approved quotation or verified invoice PDF before sending this document response.'};
   const ready={SALES:['PREPARED'],OPERATIONS:['APPROVED','COMPLETED'],ACCOUNTS:['APPROVED','COMPLETED'],CUSTOMER_SUPPORT:['REVIEWED','LINKED','CLOSED']}[c.department];
   if(!ready.includes(source.row.status))return {passed:false,message:'Complete the source review and its required department approvals before sending a substantive response.'};
   if(c.department==='OPERATIONS'){
    if(!this.operationsFacts)return {passed:false,message:'Current order and stock verification is unavailable.'};
    let facts;try{facts=await this.operationsFacts(source);}catch(error){if([403,404,409,422,503].includes(error.status))return {passed:false,message:'Recheck the assigned Operations owner and current order/stock evidence.'};throw error;}
    if(facts.requiresReview)return {passed:false,message:'Order or stock evidence needs review: '+(facts.reviewReasons??[]).join(' ')};
   }
   if(c.department==='ACCOUNTS'){
    const invoice=source.row.invoice_document_id?await this.db.prepare('SELECT status,version,customer_id FROM billing_documents WHERE id=?').get(source.row.invoice_document_id):null;
    if(!invoice||invoice.status!=='ISSUED'||invoice.customer_id!==source.customerId||invoice.version!==source.row.resolutions?.invoiceVersion||!source.row.resolutions?.invoiceCompanyConfirmed)return {passed:false,message:'Recheck the issued customer invoice and its current version before sending a financial response.'};
    if(['PAYMENT_CLAIM','PAYMENT_CONFIRMATION'].includes(source.row.category)){
     const receipt=source.row.finance_operation_id?await this.db.prepare('SELECT kind,status,customer_id FROM crm_operations WHERE id=?').get(source.row.finance_operation_id):null;
     if(source.row.status!=='COMPLETED'||receipt?.kind!=='RECEIPT'||receipt.status!=='CONFIRMED'||receipt.customer_id!==source.customerId)return {passed:false,message:'Complete verified receipt processing before sending a payment-confirmation response.'};
    }
   }
   if(source.row.quotation_id){
    const quote=await this.db.prepare("SELECT coalesce(w.status,q.status) AS status,w.version,q.customer_id,w.public_snapshot->>'companyId' AS company_id FROM quotations q LEFT JOIN crm_quotation_workflows w ON w.quotation_id=q.id WHERE q.id=? AND NOT q.is_deleted").get(source.row.quotation_id);
    if(!quote||!['APPROVED','SENT','WON','ACCEPTED'].includes(quote.status))return {passed:false,message:'The linked quotation must be approved before its commercial response is sent.'};
    if(quote.customer_id!==draft.customerId||quote.company_id!==c.company_id)return {passed:false,message:'The quotation must belong to the verified customer and company.'};
    if(draft.quotationId!==source.row.quotation_id||!Number.isSafeInteger(quote.version)||draft.linkedRecordVersion!==quote.version)return {passed:false,message:'The quotation changed or its version is unverified. Refresh source checks, review the reply and obtain a new approval.'};
    if(quote.status==='APPROVED')try{await this.quotationApproval(source.row.quotation_id);}catch(error){if([403,404,409,422,503].includes(error.status))return {passed:false,message:'Recheck the quotation pricing, validity, stock and complete approval evidence before sending.'};throw error;}
   }
  }
  return {passed:true,message:c.phase==='ACKNOWLEDGEMENT'?'Verified receipt-only reply; no commercial or financial claim is confirmed.':'The source request has been reviewed.'};
 }
 async refresh(actor,id,reason){
  validate(s.reason(),reason);
  return this.transactions.run(actor,reason,async()=>{
   const c=await this.assertAccess(actor,id);if(!c)throw notFound('Reply context not found.');
   const draft=await this.outbound.repository.lock(id);if(!draft||!['DRAFT','APPROVED'].includes(draft.status))throw conflict('Only an unsent draft may be refreshed.');
   const source=await this.source(c.department,c.intake_id,c.company_id);if(source.bank||source.customerId!==draft.customer_id)throw conflict('Review the original customer/source before refreshing this draft.');
   // Clear the approval before changing any commercial link: the existing
   // database guard binds approval to linked records as well as message text.
   await this.outbound.repository.clearApproval(id,actor.id);
   await this.db.prepare('UPDATE outbound_reply_contexts SET source_version=? WHERE draft_id=?').run(source.version,id);
   const commercial=c.phase==='RESPONSE'&&draft.message_category!=='missing_information';
   const linkedRecordVersion=commercial&&source.row.quotation_id?await this.quotationVersion(source.row.quotation_id):null;
   const links={sourceVersion:source.version,enquiryId:source.row.enquiry_id??null,quotationId:commercial?source.row.quotation_id??null:null,salesOrderId:commercial?source.row.sales_order_id??null:null,linkedRecordVersion};
   const documentBinding=await this.outbound.documents?.binding(id)??null;
   let body=draft.body_text;const generation=draft.message_category==='missing_information'?await this.generation(id):null;
   if(draft.message_category==='missing_information'&&generation?.poCorrection){
    const correction=await this.poCorrection(source);body=correction.body;
    await this.markGeneration(actor,id,body,{body,status:'CLARIFICATION_TEMPLATE',manualReviewRequired:true,poCorrection:{orderId:source.row.sales_order_id,fingerprint:correction.fingerprint}},reason);
   }
   const contentFingerprint=outboundFingerprint({recipients:draft.recipient_addresses,cc:draft.cc_addresses??[],subject:draft.subject,body},{...links,documentBinding});
   if(body!==draft.body_text)await this.outbound.repository.updateContent(id,{recipients:draft.recipient_addresses,cc:draft.cc_addresses??[],subject:draft.subject,body,fingerprint:contentFingerprint},actor.id);
   await this.db.prepare('UPDATE email_drafts SET enquiry_id=?,quotation_id=?,sales_order_id=?,linked_record_version=?,content_fingerprint=? WHERE id=?').run(links.enquiryId,links.quotationId,links.salesOrderId,linkedRecordVersion,contentFingerprint,id);
   await this.audit.record({actorId:actor.id,entity:'OUTBOUND_DRAFT',recordId:id,action:'SOURCE_REFRESHED',newValue:{sourceVersion:source.version,enquiryId:source.row.enquiry_id??null,quotationId:c.phase==='RESPONSE'?source.row.quotation_id??null:null,salesOrderId:c.phase==='RESPONSE'?source.row.sales_order_id??null:null,linkedRecordVersion},reason});
   return this.outbound.gateStatus(actor,id);
  });
 }
}
