import { AppError, conflict, notFound, validationFailed } from '../../core/errors.js';
import {normalizeReplyAddresses} from './reply-content.js';
import {outboundFingerprint} from './content-fingerprint.js';
import {replyAdministrator} from './reply-access.js';
import {DOCUMENT_MAIL_TYPES} from './document-types.js';

/** @interface OutboundMailer { name: string; send({to, cc, subject, text}): Promise<{messageId: string}> } */
export class DisabledOutboundMailer {
  get name() { return 'disabled'; }
  async send() { throw new AppError(503, 'PROVIDER_NOT_CONFIGURED', 'No outbound email provider is configured. Connectors ship OFF until set up in Integrations.'); }
}

/**
 * Draft-first outbound messages. Drafts are created by workflows or people,
 * approved by an employee (approval bound to the exact content fingerprint),
 * and sent only when every gate passes. Any failed gate blocks the send.
 */
export class OutboundService {
  constructor({ repository, gates, emailDirectory, mailer = new DisabledOutboundMailer(), transactions, audit, access }) {
    Object.assign(this, { repository, gates, emailDirectory, mailer, transactions, audit, access });
  }

  async createDraft(actor, { workflowKey = null, category, customerId, enquiryId, quotationId, salesOrderId, linkedRecordVersion=null, sourceVersion=null, recipients, cc = [], subject, body }) {
    if(typeof subject!=='string'||!subject.trim()||subject.length>300||/[\r\n]/.test(subject)||typeof body!=='string'||!body.trim()||body.length>50000)throw validationFailed('A reply needs a single-line subject and nonempty message text.');
    if(!workflowKey&&!replyAdministrator(actor))throw new AppError(403,'FORBIDDEN','A draft without a verified department is restricted to Owner or authorised Admin.');
    const content = { ...normalizeReplyAddresses(recipients,cc), subject, body };
    if([linkedRecordVersion,sourceVersion].some(v=>v!==null&&(!Number.isSafeInteger(v)||v<1)))throw validationFailed('Linked document and source versions must be positive whole numbers.');
    return this.transactions.run(actor, 'Outbound draft created', async () => {
      const draft = await this.repository.insertDraft({ ...content, fingerprint: outboundFingerprint(content,{sourceVersion,enquiryId,quotationId,salesOrderId,linkedRecordVersion}), workflowKey, category, customerId, enquiryId, quotationId, salesOrderId,linkedRecordVersion, actorId: actor?.id ?? null });
      await this.audit.record({ actorId: actor?.id, entity: 'OUTBOUND_DRAFT', recordId: draft.id, action: 'CREATE', newValue: { workflowKey, category, customerId, recipients: content.recipients, subject } });
      return this.#view(draft);
    });
  }

  async editDraft(actor, id, { recipients, cc = [], subject, body, reason,expectedFingerprint,standardize=false }) {
    this.access.require(actor,'outbound.read');
    if(typeof subject!=='string'||!subject.trim()||subject.length>300||/[\r\n]/.test(subject)||typeof body!=='string'||!body.trim()||body.length>50000)throw validationFailed('A reply needs a single-line subject and nonempty message text.');
    await this.replies?.assertAccess(actor,id);
    return this.transactions.run(actor, reason, async () => {
      const draft = await this.repository.lock(id);
      if (!draft) throw notFound('Draft not found.');
      const replyContext=await this.replies?.context?.(id);
      if((replyContext||await this.documents?.binding(id))&&expectedFingerprint!==draft.content_fingerprint)throw conflict('The draft changed. Reload before editing.','STALE_DRAFT');
      if (['SENT', 'SENDING', 'REJECTED'].includes(draft.status)) throw conflict('This draft can no longer be edited.', 'DRAFT_CLOSED');
      if(standardize)body=await this.documents?.context(id)?await this.documents.rewrite(actor,id,body,reason):await this.replies.rewriteExisting(actor,id,body,reason);
      const content = { ...normalizeReplyAddresses(recipients,cc), subject, body };
      await this.replies?.assertManualRecipients?.(id,content);
      const sourceVersion=replyContext?.source_version??null;
      const documentBinding=await this.documents?.binding(id)??null;
      const updated = await this.repository.updateContent(id, { ...content, fingerprint: outboundFingerprint(content,{sourceVersion,enquiryId:draft.enquiry_id,quotationId:draft.quotation_id,salesOrderId:draft.sales_order_id,linkedRecordVersion:draft.linked_record_version??null,documentBinding}) }, actor.id);
      await this.audit.record({ actorId: actor.id, entity: 'OUTBOUND_DRAFT', recordId: id, action: 'EDIT', oldValue: { subject: draft.subject, recipients: draft.recipient_addresses, approved: Boolean(draft.approval_request_id) }, newValue: { subject, recipients: content.recipients }, reason });
      await this.replies?.recordActivity?.(actor,id,'REPLY_EDITED',reason);
      return this.#view(updated);
    });
  }

  async evaluate(draftRow,actor) {
    const draft = this.#view(draftRow);
    const customer = await this.repository.customer(draft.customerId);
    const approvalRow = await this.repository.approvalFor(draftRow);
    const linkedItems=this.repository.itemIds?await this.repository.itemIds(draft):[];
    const sourceItems=this.replies?.itemIds?await this.replies.itemIds(draft.id):[];
    const ctx = {
      draft, customer: customer ? { ...customer, approvalState: customer.approval_state } : null,
      registeredEmails: customer ? await this.emailDirectory.registeredEmails(customer.id) : [],
      checklistTicked: customer && draft.category ? await this.repository.checklistTicked(customer.id, draft.category) : false,
      manualResponse: await this.repository.manualResponseReason(draft.customerId,[...new Set([...linkedItems,...sourceItems])]),
      approval: approvalRow ? { fingerprint: approvalRow.payload_fingerprint, approvedBy: approvalRow.approved_by, decisionId: approvalRow.decision_id } : null
    };
    const results = [];
    const documentContext=await this.documents?.context(draft.id);
    if(this.documents&&!documentContext&&Object.keys(DOCUMENT_MAIL_TYPES).some(key=>key.toLowerCase()===draft.category))results.push({gate:'DOCUMENT_PACKAGE',passed:false,message:'Prepare and attach the verified business document before sending this document email.'});
    if(documentContext||(await this.documents?.attachments(draft.id))?.length){
      try{await this.documents.check(actor,draftRow);results.push({gate:'DOCUMENT_PACKAGE',passed:true,message:documentContext?'Current approved source and exact PDF attachments verified.':'Saved supporting PDF bytes verified; business approvals are checked separately.'});}
      catch(error){if(![404,409,422].includes(error.status))throw error;results.push({gate:'DOCUMENT_PACKAGE',passed:false,message:error.message});}
    }
    const supplier=documentContext&&['SUPPLIER_RFQ','SUPPLIER_PO'].includes(documentContext.purpose);
    for (const gate of this.gates) {
      // Supplier documents use their active supplier/contact checks, not a
      // fabricated customer or a customer-only communications checklist.
      if(supplier&&['VERIFIED_RECORD','REGISTERED_EMAIL','CUSTOMER_CHECKLIST'].includes(gate.name))continue;
      results.push({ gate: gate.name, ...(await gate.check(ctx)) });
    }
    if(this.mailer.readiness){const context=await this.replies?.context(draft.id);results.push({gate:'EMAIL_PROVIDER',...this.mailer.readiness(context?.source_mailbox??documentContext?.origin?.mailbox)});}
    return { passed: results.every((r) => r.passed), results, decisionId: ctx.approval?.decisionId ?? null };
  }

  async gateStatus(user, id) {
    this.access.require(user, 'outbound.read');
    const context=await this.replies?.assertAccess(user,id);
    const draft = await this.repository.get(id);
    if (!draft) throw notFound('Draft not found.');
    const attempts=this.repository.attempts?await this.repository.attempts(id):[];
    const documentContext=await this.documents?.context(id)??null;
    return { draft: {...this.#view(draft),replyContext:context??null,documentContext,attachments:await this.documents?.attachments(id)??[],selfApprovalAllowed:context?.phase==='RESPONSE'&&context.manual===true&&draft.message_category!=='missing_information',generation:context?.manual?await this.replies?.generation?.(id)??null:documentContext?{status:documentContext.generation_status,manualReviewRequired:true}:null}, attempts, ...(await this.evaluate(draft,user)) };
  }

  async approve(actor, id, reason,expectedFingerprint) {
    this.access.require(actor, 'outbound.approve');
    await this.replies?.assertAccess(actor,id);
    return this.transactions.run(actor, reason, async () => {
      const draft = await this.repository.lock(id);
      if (!draft) throw notFound('Draft not found.');
      if([draft.created_by,draft.updated_by].includes(actor.id)&&!await this.replies?.selfApprovalAllowed?.(id))throw conflict('A different authorised employee must approve the text you created or edited.','INDEPENDENT_REVIEW_REQUIRED');
      const replyContext=await this.replies?.context?.(id);
      if((replyContext||await this.documents?.binding(id))&&expectedFingerprint!==draft.content_fingerprint)throw conflict('The draft changed. Reload before approving.','STALE_DRAFT');
      if (draft.status !== 'DRAFT') throw conflict(`Draft is ${draft.status}.`, 'DRAFT_NOT_PENDING');
      if(this.documents)await this.documents.check(actor,draft);
      const { requestId } = await this.repository.createApproval({ actorId: actor.id, fingerprint: draft.content_fingerprint, snapshot: { draftId: id, subject: draft.subject, recipients: draft.recipient_addresses,quotationId:draft.quotation_id??null,linkedRecordVersion:draft.linked_record_version??null,sourceVersion:replyContext?.source_version??null, reason } });
      await this.repository.attachApproval(id, requestId, actor.id);
      await this.audit.record({ actorId: actor.id, entity: 'OUTBOUND_DRAFT', recordId: id, action: 'APPROVE', newValue: { fingerprint: draft.content_fingerprint }, reason });
      await this.replies?.recordActivity?.(actor,id,'REPLY_APPROVED',reason);
      return this.#view(await this.repository.get(id));
    });
  }

  async reject(actor, id, reason) {
    this.access.require(actor, 'outbound.approve');
    await this.replies?.assertAccess(actor,id);
    return this.transactions.run(actor, reason, async () => {
      const draft = await this.repository.lock(id);
      if (!draft) throw notFound('Draft not found.');
      if (['SENT', 'SENDING'].includes(draft.status)) throw conflict('A sent message cannot be rejected.', 'DRAFT_CLOSED');
      await this.repository.setStatus(id, 'REJECTED');
      await this.audit.record({ actorId: actor.id, entity: 'OUTBOUND_DRAFT', recordId: id, action: 'REJECT', reason });
      return this.#view(await this.repository.get(id));
    });
  }

  /**
   * Sends when every gate passes. Retrying with the same key returns the first
   * outcome. email_send_attempts is append-only, so the draft is held in
   * SENDING (row lock + status) during the provider call and the attempt row is
   * written once with its final result. A crash mid-call leaves the draft
   * visibly SENDING for a person to resolve; it is never resent automatically.
   */
  async send(actor, id, idempotencyKey,expectedFingerprint) {
    this.access.require(actor, 'outbound.approve');
    const context=await this.replies?.assertAccess(actor,id);
    if (!idempotencyKey) throw validationFailed('An idempotency key is required to send.');
    const prepared = await this.transactions.run(actor, 'Outbound send', async () => {
      const draft = await this.repository.lock(id);
      if (!draft) throw notFound('Draft not found.');
      const previous = await this.repository.attemptByKey(id, idempotencyKey);
      if (previous) return { replay: previous };
      if((context||await this.documents?.binding(id))&&expectedFingerprint!==draft.content_fingerprint)throw conflict('The draft changed. Reload before sending.','STALE_DRAFT');
      if (draft.status === 'SENT') throw conflict('This draft was already sent.', 'ALREADY_SENT');
      if (draft.status === 'SENDING') throw conflict('This draft is being sent. Check its status before retrying.', 'SEND_IN_PROGRESS');
      if (draft.status !== 'APPROVED') throw conflict('Only an approved draft can be sent.','DRAFT_NOT_APPROVED');
      const evaluation = await this.evaluate(draft,actor);
      await this.repository.setStatus(id, draft.status, { gateResult: evaluation.results, contextState: evaluation.passed ? 'READY' : 'NEEDS_INFORMATION' });
      if (!evaluation.passed) {
        await this.audit.record({ actorId: actor.id, entity: 'OUTBOUND_DRAFT', recordId: id, action: 'SEND_BLOCKED', newValue: { failed: evaluation.results.filter((r) => !r.passed).map((r) => r.gate) } });
        return { blocked: evaluation };
      }
      const documentContext=await this.documents?.context(id);
      const thread=await this.replies?.thread?.(id);
      const attachments=await this.documents?.files(id)??[];
      await this.repository.setStatus(id, 'SENDING');
      return { draft, thread, attachments,documentContext, decisionId: evaluation.decisionId, attemptNumber: await this.repository.nextAttemptNumber(id) };
    });
    if (prepared.blocked) throw new AppError(409, 'GATE_BLOCKED', `Not sent: ${prepared.blocked.results.find((r) => !r.passed).message}`, { gates: prepared.blocked.results });
    if (prepared.replay) {
      if(prepared.replay.status!=='SENT')throw new AppError(409,'PREVIOUS_SEND_FAILED','This send attempt did not succeed. Review its delivery history before starting another attempt.');
      return { status: prepared.replay.status, attemptId: prepared.replay.id, providerMessageId: prepared.replay.provider_message_id, replay: true };
    }
    const { draft, thread, attachments,documentContext, decisionId, attemptNumber } = prepared;
    let outcome;
    try {
      const result = await this.mailer.send({ to: draft.recipient_addresses, cc: draft.cc_addresses, subject: draft.subject, text: draft.body_text,attachments, mailbox:context?.source_mailbox??documentContext?.origin?.mailbox,draftId:id,idempotencyKey,inReplyTo:context?.source_message_id??documentContext?.origin?.messageId,references:thread?.references??documentContext?.origin?.references });
      if(!result?.messageId)throw Object.assign(new Error('The provider did not return a delivery receipt. Check delivery before retrying.'),{deliveryUncertain:true,code:'DELIVERY_UNCERTAIN'});
      outcome = { status: 'SENT', providerMessageId: result.messageId };
    } catch (error) {
      outcome = { status: 'FAILED', error: String(error?.message || error).slice(0, 300), code: error?.code, uncertain:error?.deliveryUncertain!==false&&error?.code!=='PROVIDER_NOT_CONFIGURED'&&error?.code!=='SENDER_NOT_CONFIGURED' };
    }
    const attempt = await this.transactions.run(actor, 'Outbound send result', async () => {
      const row = await this.repository.insertAttempt({ draftId: id, decisionId, attempt: attemptNumber, key: idempotencyKey, ...outcome });
      await this.repository.setStatus(id, outcome.status === 'SENT' ? 'SENT' : outcome.uncertain?'SENDING':'APPROVED');
      await this.audit.record({ actorId: actor.id, entity: 'OUTBOUND_DRAFT', recordId: id, action: outcome.status === 'SENT' ? 'SENT' : outcome.uncertain?'DELIVERY_UNCERTAIN':'SEND_FAILED', newValue: { attempt: attemptNumber, provider: this.mailer.name, providerMessageId: outcome.providerMessageId, error: outcome.error } });
      if(outcome.status==='SENT')await this.replies?.recordActivity?.(actor,id,'REPLY_SENT','Approved reply sent',{providerMessageId:outcome.providerMessageId});
      if(outcome.status==='SENT')await this.documents?.recordSent?.(actor,id,outcome.providerMessageId);
      return row;
    });
    if (outcome.status !== 'SENT') throw new AppError(outcome.code === 'PROVIDER_NOT_CONFIGURED' ? 503 : 502, outcome.code || 'SEND_FAILED', `Not sent: ${outcome.error}`);
    const businessUpdate=await this.documents?.finishBusinessEvent?.(actor,id);
    return { status: 'SENT', attemptId: attempt.id, providerMessageId: outcome.providerMessageId, replay: false,...(businessUpdate?{businessUpdate}:{}) };
  }

  async list(user, query) {
    this.access.require(user, 'outbound.read');
    const { total, rows } = await this.repository.list({...query,user});
    return { data: rows.map((r) => ({ ...this.#view(r), customerName: r.customer_name })), pagination: { page: query.page, pageSize: query.pageSize, total, pages: Math.ceil(total / query.pageSize) } };
  }

  async setChecklist(actor, customerId, category, ticked, reason) {
    this.access.require(actor, 'outbound.checklist.manage');
    return this.transactions.run(actor, reason, async () => {
      if (!await this.repository.customer(customerId)) throw notFound('Customer not found.');
      const old = await this.repository.setChecklist(customerId, category, ticked, actor.id, reason);
      await this.audit.record({ actorId: actor.id, entity: 'CUSTOMER_CHECKLIST', recordId: `${customerId}:${category}`, action: ticked ? 'TICK' : 'UNTICK', oldValue: { ticked: old }, newValue: { ticked }, reason });
      return this.repository.checklist(customerId);
    });
  }

  async checklist(user, customerId) {
    this.access.require(user, 'outbound.read');
    return this.repository.checklist(customerId);
  }

  #view(d) {
    return {
      id: d.id, status: d.status, workflowKey: d.workflow_key, category: d.message_category, customerId: d.customer_id, enquiryId: d.enquiry_id, quotationId: d.quotation_id,salesOrderId:d.sales_order_id,linkedRecordVersion:d.linked_record_version??null,
      recipients: d.recipient_addresses, cc: d.cc_addresses, subject: d.subject, body: d.body_text, contentFingerprint: d.content_fingerprint,
      contextState: d.context_state, approved: Boolean(d.approval_request_id), createdBy:d.created_by,updatedBy:d.updated_by,gateResult: d.gate_result, createdAt: d.created_at, updatedAt: d.updated_at
    };
  }
}
