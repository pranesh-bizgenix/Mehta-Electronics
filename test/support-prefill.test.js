import test from 'node:test';
import assert from 'node:assert/strict';
import {supportCasePrefill} from '../apps/web/features/support-intake/prefill.ts';
const source=()=>({payload:{request:{invoiceNumbers:['INV-1'],productCodes:['PART-1'],serialNumbers:['SERIAL-1'],issueDescription:'Customer reports overheating'},products:[{partCode:'PART-1'}],intent:{summary:'Warranty enquiry'}}});
test('Support case drafts reuse extracted facts without fabricating decisions or inspection',()=>{
 const d=source(),before=JSON.stringify(d);
 assert.deepEqual(supportCasePrefill(d,'SUPPORT'),{orderReference:'INV-1',complaint:'Customer reports overheating'});
 assert.deepEqual(supportCasePrefill(d,'WARRANTY'),{invoiceReference:'INV-1',serialNumber:'SERIAL-1'});
 assert.deepEqual(supportCasePrefill(d,'RETURN'),{invoiceReference:'INV-1',product:'PART-1',reasonForReturn:'Customer reports overheating'});
 assert.equal(JSON.stringify(d),before);
});
test('Multiple distinct invoice products or serials require explicit selection',()=>{
 const d=source();d.payload.request.invoiceNumbers.push('INV-2');d.payload.products.push({partCode:'PART-2'});d.payload.request.serialNumbers.push('SERIAL-2');
 assert.equal(supportCasePrefill(d,'RETURN').invoiceReference,'');assert.equal(supportCasePrefill(d,'RETURN').product,'');assert.equal(supportCasePrefill(d,'WARRANTY').serialNumber,'');
});
test('The reviewed CRM invoice supplies warranty date and takes precedence over ambiguous extracted references',()=>{
 const d=source();d.payload.request.invoiceNumbers.push('INV-OTHER');d.reviewedInvoice={id:'reviewed-id',number:'REVIEWED-1',date:'2026-11-10'};
 assert.deepEqual(supportCasePrefill(d,'WARRANTY'),{invoiceReference:'REVIEWED-1',purchaseDate:'2026-11-10',serialNumber:'SERIAL-1'});
 assert.equal(supportCasePrefill(d,'RETURN').invoiceReference,'REVIEWED-1');
});
