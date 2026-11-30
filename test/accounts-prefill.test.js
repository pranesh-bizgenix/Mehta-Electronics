import test from 'node:test';
import assert from 'node:assert/strict';
import {accountPrefill} from '../apps/web/features/accounts-intake/prefill.ts';
const fixture=category=>({category,source:{claimedAmount:'123.45',statedDueAmount:'456.78',adjustmentAmount:'9.10',currency:'INR',paymentDate:'2026-11-30',statedDueDate:'2026-12-10',paymentReferences:['BANK-1']},resolutions:{}});
for(const category of ['CREDIT_NOTE','DEBIT_NOTE','PAYMENT_CLAIM','PAYMENT_CONFIRMATION','DUE_PAYMENT','REMINDER','PAYMENT_STATUS','PAYMENT_DISPUTE','OTHER_PAYMENT','INVOICE'])test(category+' proposes the corresponding email amount without crossing financial meanings',()=>{
 const d=fixture(category),before=JSON.stringify(d),p=accountPrefill(d);
 assert.equal(p.amount,['CREDIT_NOTE','DEBIT_NOTE'].includes(category)?'9.10':['PAYMENT_CLAIM','PAYMENT_CONFIRMATION'].includes(category)?'123.45':category==='INVOICE'?'':'456.78');
 assert.equal(p.paymentReference,'BANK-1');assert.equal(p.currency,'INR');assert.equal(JSON.stringify(d),before);
});
test('A saved blank financial review is retained rather than repopulated from email',()=>{const d=fixture('PAYMENT_CLAIM');d.resolutions={amount:null,paymentReference:null,currency:null};const p=accountPrefill(d);assert.equal(p.amount,'');assert.equal(p.paymentReference,'');assert.equal(p.currency,'');});
test('Multiple bank references need selection while repeated copies of one reference remain unambiguous',()=>{const d=fixture('PAYMENT_CLAIM');d.source.paymentReferences.push('BANK-2');assert.equal(accountPrefill(d).paymentReference,'');d.source.paymentReferences=['BANK-1',' BANK-1 '];assert.equal(accountPrefill(d).paymentReference,'BANK-1');});
