import assert from 'node:assert/strict';
import {test} from 'node:test';
import {quotationNumberError} from '../public/quotation-input.js';

for(const field of ['quantity','unitPrice','discountPercent','taxPercent'])test(`${field}: reject unsupported notation without transforming it`,()=>{
 for(const value of ['-2','-100','-10','-18','-0','+2','1e3','1E3','1,000',' 2 ','NaN','Infinity','.5','2.','1.1234567','1234567890123','2.3.4','',null,2]){
  assert.equal(typeof quotationNumberError(value,field),'string',`${field}: ${value}`);
 }
});
test('quantity is strictly positive with exact six-place precision',()=>{
 assert.match(quotationNumberError('0','quantity'),/greater than zero/);
 assert.match(quotationNumberError('000.000000','quantity'),/greater than zero/);
 for(const value of ['0.000001','2','2.50','999999999999.999999'])assert.equal(quotationNumberError(value,'quantity'),null);
});
test('rates retain existing nonnegative semantics and percentage bounds are exact',()=>{
 for(const value of ['0','100','0.000001','999999999999.999999'])assert.equal(quotationNumberError(value,'unitPrice'),null);
 for(const field of ['discountPercent','taxPercent']){
  for(const value of ['0','18','99.999999','100.000000'])assert.equal(quotationNumberError(value,field),null);
  for(const value of ['100.000001','101'])assert.match(quotationNumberError(value,field),/between 0 and 100/);
 }
 assert.throws(()=>quotationNumberError('1','unknown'),TypeError);
});
