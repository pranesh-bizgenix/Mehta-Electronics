import test from 'node:test';
import assert from 'node:assert/strict';
import {proposeOperationsItems} from '../src/modules/operations-intake/prefill.js';
test('Ten extracted Operations lines propose exact catalogue identities and preserve source quantities',()=>{
 const lines=Array.from({length:10},(_,i)=>({lineId:String(i+1),productCode:'PART-'+i,quantity:'1.000001',uom:null}));
 const items=lines.map((line,i)=>({id:i+1,part_code:line.productCode,uom:'Nos'})),before=JSON.stringify(lines);
 assert.deepEqual(proposeOperationsItems(lines,items),lines.map((line,i)=>({lineId:line.lineId,itemId:i+1,quantity:'1.000001',uom:'Nos'})));
 assert.equal(JSON.stringify(lines),before);
});
test('Ambiguous codes and lookalikes do not select a product or invent a missing quantity',()=>{
 const lines=[{lineId:'1',productCode:'A',quantity:null,uom:null},{lineId:'2',productCode:'a',quantity:'2',uom:'Box'}];
 assert.deepEqual(proposeOperationsItems(lines,[{id:1,part_code:'A',uom:'Nos'},{id:2,part_code:'A',uom:'Nos'}]),[{lineId:'1',quantity:'',uom:''},{lineId:'2',quantity:'2',uom:'Box'}]);
});
test('A customer-supplied unit is retained for review even if the catalogue differs',()=>{
 assert.deepEqual(proposeOperationsItems([{lineId:'1',productCode:'A',quantity:'2',uom:'Box'}],[{id:1,part_code:'A',uom:'Nos'}]),[{lineId:'1',itemId:1,quantity:'2',uom:'Box'}]);
});
