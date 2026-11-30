import type {AccountDetail} from './api';

/** Email facts are proposals. A saved staff review, including a blank, takes precedence. */
export function accountPrefill(detail:AccountDetail){
 const {source:s,resolutions:r,category}=detail;
 const value=(key:'amount'|'currency'|'paymentDate'|'dueDate'|'paymentReference',fallback:string|null)=>Object.hasOwn(r,key)?r[key]??'':fallback??'';
 const amount=['CREDIT_NOTE','DEBIT_NOTE'].includes(category)?s.adjustmentAmount:
  ['PAYMENT_CLAIM','PAYMENT_CONFIRMATION'].includes(category)?s.claimedAmount:
  ['DUE_PAYMENT','REMINDER','PAYMENT_STATUS','PAYMENT_DISPUTE','OTHER_PAYMENT'].includes(category)?s.statedDueAmount:null;
 const references=[...new Set(s.paymentReferences.filter(v=>v.trim()).map(v=>v.trim()))];
 return {amount:value('amount',amount),currency:value('currency',s.currency),paymentDate:value('paymentDate',s.paymentDate),dueDate:value('dueDate',s.statedDueDate),paymentReference:value('paymentReference',references.length===1?references[0]:null)};
}
