import {validationFailed} from '../../core/errors.js';

export const DEPARTMENTS=['SALES','OPERATIONS','ACCOUNTS','CUSTOMER_SUPPORT'];
export const PHASES=['ACKNOWLEDGEMENT','RESPONSE'];
export const REPLY_KINDS=['STANDARD','MISSING_INFORMATION','PO_CORRECTION'];
export const CLARIFICATION_FIELDS=['PO number','PO date','Company name','Billing address','Delivery address','GST number','Contact person','Email','Phone number','Item description','Product code','HSN/SAC code','Quantity','Unit of measurement','Unit price','Discount','GST rate','Taxable amount','PO total','Delivery date','Payment terms','Other terms','Supporting document'];
export function clarificationText(fields,department){
 if(!Array.isArray(fields)||!fields.length||fields.some(f=>!CLARIFICATION_FIELDS.includes(f)))throw validationFailed('Select the missing details from the supported field list.');
 return ['Dear Customer,','','To continue reviewing your request, please provide the following details:',...([...new Set(fields)].map(f=>'- '+f)),'','This request for information does not confirm a price, order, stock availability, payment or warranty decision.','','Regards',`Mehta Electric Corporation — ${department.replaceAll('_',' ')}`].join('\n');
}
export const replyWorkflow=department=>({SALES:'sales_reply',OPERATIONS:'operations_reply',ACCOUNTS:'accounts_reply',CUSTOMER_SUPPORT:'support_reply'})[department];
export function replyContent(source,phase,proposal){
 if(!DEPARTMENTS.includes(source.department)||!PHASES.includes(phase))throw validationFailed('Choose a supported reply department and phase.');
 const subject=('Re: '+String(source.subject||'Your enquiry').replace(/^\s*re:\s*/i,'').replace(/[\r\n]/g,' ')).slice(0,300);
 if(proposal!=null&&(typeof proposal!=='string'||!proposal.trim()||proposal.length>50000||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(proposal)))throw validationFailed('Reply text must contain 1–50000 characters without control characters.');
 const department={SALES:'Sales',OPERATIONS:'Operations',ACCOUNTS:'Accounts',CUSTOMER_SUPPORT:'Customer Support'}[source.department];
 // Receipt-only fallback: never turn an email claim into a price, stock, payment or warranty fact.
 const body=proposal?.trim()??[
  'Dear Customer,','',`Thank you for contacting Mehta Electric Corporation. Our ${department} team has received your request${source.reference?' regarding '+source.reference:''}.`,
  '',phase==='ACKNOWLEDGEMENT'?'We will review the information provided and contact you if further details are needed.':'Your request is under review. We will confirm the verified details before proceeding.',
  '',...(source.department==='ACCOUNTS'?['This acknowledgement does not confirm receipt of payment or a change to your account balance.','']:[]),
  'Regards',`Mehta Electric Corporation — ${department}`
 ].join('\n');
 return {subject,body};
}
export function normalizeReplyAddresses(recipients,cc=[]){
 if(!Array.isArray(recipients)||!Array.isArray(cc)||[...recipients,...cc].some(v=>typeof v!=='string'))throw validationFailed('Recipients and CC must be email-address arrays.');
 const clean=values=>[...new Set(values.map(v=>String(v).trim().toLowerCase()))].sort();
 const to=clean(recipients),copy=clean(cc).filter(v=>!to.includes(v));
 if(!to.length||to.length+copy.length>20||[...to,...copy].some(v=>!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(v)||/[\r\n]/.test(v)))throw validationFailed('Use valid recipient addresses, without headers or display names.');
 return {recipients:to,cc:copy};
}
