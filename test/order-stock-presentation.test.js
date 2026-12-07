import {test} from 'node:test';
import assert from 'node:assert/strict';
import {publicStockEvidence} from '../src/modules/stock/fulfillment.js';

function group(overrides={}){
 return {itemId:1,item:{part_code:'EXAMPLE'},uom:'NOS',basis:'FREE_STOCK',requestedQuantity:'10.000000',pending:[],legacyCount:0,ownership:true,reservationIssues:[],plan:{status:'VERIFIED',issues:[],stockInHand:'12.000000',reservedQuantity:'2.000000',freeQuantity:'10.000000',selectedReservedQuantity:null,available:true},...overrides};
}
const present=g=>publicStockEvidence({groups:[g]})[0];

test('full stock shows zero shortage and sufficient available quantity',()=>{
 const row=present(group());assert.equal(row.shortageQuantity,'0.000000');assert.equal(row.available,true);
});
test('partial stock shows the exact missing quantity without float rounding',()=>{
 const g=group({requestedQuantity:'10.000001'});g.plan.freeQuantity='3.000002';
 const row=present(g);assert.equal(row.shortageQuantity,'6.999999');assert.equal(row.available,false);
});
test('zero stock leaves the entire demand pending',()=>{
 const g=group();g.plan.freeQuantity='0';assert.equal(present(g).shortageQuantity,'10.000000');
});
test('negative source free balance never inflates the shortage beyond order demand',()=>{
 const g=group();g.plan.freeQuantity='-2';const row=present(g);assert.equal(row.shortageQuantity,'10.000000');assert.equal(row.available,false);
});
test('reserved stock uses only the selected reservation, never the free balance',()=>{
 const g=group({basis:'RESERVED_STOCK'});g.plan.selectedReservedQuantity='4';g.plan.freeQuantity='100';
 assert.equal(present(g).shortageQuantity,'6.000000');assert.equal(present(g).available,false);
});
test('pending dispatch reconciliation cannot be advertised as verified availability',()=>{
 const row=present(group({pending:[{id:'unreviewed-movement'}]}));assert.equal(row.available,null);assert.equal(row.shortageQuantity,null);assert.ok(row.issues.includes('STOCK_CONSUMPTION_REVIEW_REQUIRED'));
});
test('historical movements and unproven reservation ownership stay blocked',()=>{
 for(const overrides of [{legacyCount:1},{ownership:false}]){const row=present(group(overrides));assert.equal(row.available,null);assert.equal(row.shortageQuantity,null);}
});
test('stale and missing source balances never produce a fabricated shortage',()=>{
 for(const status of ['STALE','UNVERIFIED','REVIEW_REQUIRED']){const g=group();g.plan.status=status;assert.equal(present(g).shortageQuantity,null);assert.equal(present(g).available,null);}
 const g=group();g.plan.freeQuantity=null;assert.equal(present(g).shortageQuantity,null);
});
test('unresolved reservation reflection is retained in the public stock decision',()=>{
 const row=present(group({reservationIssues:['TRANSFERRED_RESERVATION_REFERENCE_REQUIRED']}));assert.equal(row.available,null);assert.equal(row.shortageQuantity,null);assert.ok(row.issues.includes('TRANSFERRED_RESERVATION_REFERENCE_REQUIRED'));
});
test('large decimal quantities retain the final unit of precision',()=>{
 const g=group({requestedQuantity:'9007199254740993.123456'});g.plan.freeQuantity='9007199254740993.123455';assert.equal(present(g).shortageQuantity,'0.000001');
});


test('receipt and dispatch holds never expose a usable free or selected reservation balance',()=>{
 for(const patch of [{reservationIssues:['RECEIPT_SOURCE_RECONCILIATION_REQUIRED']},{pending:[{id:'pending'}]},{legacyCount:1},{ownership:false}]){
  const g=group({...patch,basis:'RESERVED_STOCK'});g.plan.selectedReservedQuantity='4';const row=present(g);
  assert.equal(row.available,null);assert.equal(row.freeQuantity,null);assert.equal(row.selectedReservedQuantity,null);assert.equal(row.shortageQuantity,null);assert.equal(row.stockInHand,'12.000000');
 }
});
