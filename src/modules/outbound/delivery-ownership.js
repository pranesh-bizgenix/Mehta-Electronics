/** Reviewed against the existing MEHETA send branches (265/266, 267,
 * 268/346/364). Ownership does not change when the scenario is switched OFF:
 * CRM must never become an implicit second sender or automatic fallback. */
export const INVOICE_COPY_ACTIONS=['REQUEST_INVOICE_COPY','RESEND_EXISTING_INVOICE','INVOICE_COPY_REQUEST'];
export function makeOwnsInvoiceCopy(source){
 if(source?.department!=='ACCOUNTS'||source.row?.category!=='INVOICE')return false;
 const action=source.row.source?.action??source.row.request?.intent?.action??source.row.original_payload?.request?.intent?.action;
 return !action||INVOICE_COPY_ACTIONS.includes(action);
}
export function initialReplyOwner(source){
 return ['OPERATIONS','CUSTOMER_SUPPORT'].includes(source?.department)||makeOwnsInvoiceCopy(source)?'MAKE':'CRM';
}
export function replyOwnershipBlock(source,phase,{manual=false}={}){
 if(initialReplyOwner(source)!=='MAKE'||phase==='RESPONSE'&&manual)return null;
 return 'The existing Make scenario owns this initial acknowledgement or automated answer. CRM will not prepare or send a second copy. Use a staff-written follow-up only for a new reviewed update.';
}
export const invoiceCopyOwnershipMessage='Requested existing invoice copies belong to the Make Accounts branch. CRM does not prepare or resend the same invoice-copy reply. New issued-invoice emails and staff-written follow-ups remain separate.';
