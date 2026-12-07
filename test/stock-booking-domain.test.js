import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bookingCommand,bookingQuantities,bookingBalance} from '../src/modules/stock/booking-domain.js';
import {receiptMovement,acceptedReceiptQuantity} from '../src/modules/stock/receipt-reconciliation.js';
const key='11111111-1111-4111-8111-111111111111';
const command=()=>({requestKey:key,version:1,mode:'BOOK_AVAILABLE',deliveryDate:'2099-01-01',lines:[{lineId:1,quantity:'3'}],reason:'Reviewed physical stock'});
const lines=[{id:1,item_id:5,uom:'NOS',ordered:'10',fulfilled:'0',stockBasis:'FREE_STOCK'}];
const group=()=>({lineIds:[1],plan:{status:'VERIFIED',freeQuantity:'4'},pending:[],legacyCount:0,ownership:true,reservationIssues:[]});
test('booking commands normalize exact decimals and retain retry identity',()=>{const b=bookingCommand(command());assert.equal(b.lines[0].quantity,'3.000000');assert.equal(b.requestKey,key);});
test('wait never accepts quantities or a delivery promise',()=>{const b={...command(),mode:'WAIT_COMPLETE',lines:[]};delete b.deliveryDate;assert.equal(bookingCommand(b).lines.length,0);assert.throws(()=>bookingCommand({...b,lines:command().lines}));assert.throws(()=>bookingCommand({...b,deliveryDate:'2099-01-01'}));});
test('invalid dates and duplicate line IDs are rejected',()=>{assert.throws(()=>bookingCommand({...command(),deliveryDate:'2099-02-30'}));assert.throws(()=>bookingCommand({...command(),lines:[...command().lines,...command().lines]}));});
test('partial booking stays within current stock and pending demand',()=>{assert.equal(bookingQuantities(lines,command().lines,[group()]).length,1);for(const quantity of ['0','-1','5','11'])assert.throws(()=>bookingQuantities(lines,[{lineId:1,quantity}],[group()]));});
test('separate lines for the same product cannot overbook their shared balance',()=>{const duplicate=[...lines,{...lines[0],id:2}],g=group();g.lineIds=[1,2];assert.throws(()=>bookingQuantities(duplicate,[{lineId:1,quantity:'3'},{lineId:2,quantity:'2'}],[g]));});
test('stale sources, consumption holds and unproven ownership block booking',()=>{for(const patch of [{pending:[{}]},{legacyCount:1},{ownership:false},{reservationIssues:['UNRESOLVED']},{plan:{status:'STALE',freeQuantity:'4'}}])assert.throws(()=>bookingQuantities(lines,command().lines,[{...group(),...patch}]));});
test('pending and reserved balances remain exact after partial dispatch',()=>{assert.deepEqual(bookingBalance('10','2','3'),{reservedQuantity:'3.000000',pendingQuantity:'8.000000',unbookedQuantity:'5.000000'});assert.throws(()=>bookingBalance('10','2','9'));});
function receipt(){return {lot:{company_id:key,uom:'NOS',quantity:'3'},grn:{reference:'GRN-EXAMPLE',receivedDate:'2026-12-05',acceptedQuantity:'5'},itemSource:{name:'EXAMPLE',guid:'item-guid'},voucher:{record_key:'receipt-key',raw_record:{GUID:'native-receipt',VOUCHERTYPENAME:'Receipt Note',DATE:'20261205',REFERENCE:'GRN-EXAMPLE','ALLINVENTORYENTRIES.LIST':[{STOCKITEMNAME:'EXAMPLE',ACTUALQTY:'5 NOS'}]}},index:0,sourceTimestamp:'2026-12-05T06:00:00Z'};}
test('receipt matching uses the retained item, exact GRN reference and native quantity',()=>{const r=receipt(),match=receiptMovement(r);assert.equal(match.quantity,'5.000000');assert.equal(match.movementIdentity.length,64);r.voucher.record_key='reimport-key';assert.equal(receiptMovement(r).movementIdentity,match.movementIdentity);});
test('wrong items, units, references and over-receipts cannot be reconciled',()=>{for(const patch of [{STOCKITEMNAME:'OTHER'},{ACTUALQTY:'5 BOX'},{ACTUALQTY:'-5 NOS'},{STOCKITEMGUID:'other-item'}]){const r=receipt();Object.assign(r.voucher.raw_record['ALLINVENTORYENTRIES.LIST'][0],patch);assert.throws(()=>receiptMovement(r));}const r=receipt();r.grn.reference='OTHER';assert.throws(()=>receiptMovement(r));r.grn.reference='GRN-EXAMPLE';r.lot.quantity='6';assert.throws(()=>receiptMovement(r));});
test('cancelled, optional, undated and unidentified movements remain blocked',()=>{for(const patch of [{ISCANCELLED:'Yes'},{ISOPTIONAL:'Yes'},{DATE:'20261204'},{GUID:null},{VOUCHERTYPENAME:'Sales'},{GUID:{}},{ISOPTIONAL:'yes'},{ISCANCELLED:'1'}]){const r=receipt();Object.assign(r.voucher.raw_record,patch);assert.throws(()=>receiptMovement(r));}});
test('a native receipt containing rejected goods cannot certify the accepted-only balance',()=>{const r=receipt();r.grn.acceptedQuantity='4';assert.throws(()=>receiptMovement(r));delete r.grn.acceptedQuantity;assert.throws(()=>receiptMovement(r));});
test('reordered repeated item lines share one native quantity budget',()=>{const r=receipt();r.voucher.raw_record['ALLINVENTORYENTRIES.LIST'].push({STOCKITEMNAME:'EXAMPLE',ACTUALQTY:'2 NOS'});r.grn.acceptedQuantity='7';const before=receiptMovement(r);r.voucher.raw_record['ALLINVENTORYENTRIES.LIST'].reverse();r.index=1;const after=receiptMovement(r);assert.equal(before.movementIdentity,after.movementIdentity);assert.equal(after.quantity,'7.000000');});
test('a master rename and unit case cannot reopen an already used native movement budget',()=>{const r=receipt(),before=receiptMovement(r);r.itemSource.name='RENAMED';r.lot.uom='nos';r.voucher.raw_record['ALLINVENTORYENTRIES.LIST'][0].STOCKITEMNAME='RENAMED';assert.equal(receiptMovement(r).movementIdentity,before.movementIdentity);});
test('the exact mapped native item line is selected without a manually entered row number',()=>{const r=receipt();r.index=undefined;r.voucher.raw_record['ALLINVENTORYENTRIES.LIST'].unshift({STOCKITEMNAME:'OTHER',ACTUALQTY:'99 NOS'});const result=receiptMovement(r);assert.equal(result.voucherLineIndex,1);assert.equal(result.quantity,'5.000000');});

test('repeated supplier item lines share their accepted-only native receipt budget',()=>{
 const lot={po_line_key:'a',item_id:5,uom:'NOS'},po={lines:[{lineKey:'a',itemId:5,uom:'NOS'},{lineKey:'b',itemId:5,uom:'NOS'},{lineKey:'c',itemId:6,uom:'NOS'},{lineKey:'d',itemId:5,uom:'BOX'}]};
 const grn={lines:[{poLineKey:'a',accepted:'2.000001',rejected:'9'},{poLineKey:'b',accepted:'3.000002',rejected:'1'},{poLineKey:'c',accepted:'100'},{poLineKey:'d',accepted:'50'}]};
 assert.equal(acceptedReceiptQuantity(grn,po,lot),'5.000003');assert.throws(()=>acceptedReceiptQuantity(grn,po,{...lot,item_id:6}));assert.throws(()=>acceptedReceiptQuantity(grn,po,{...lot,uom:'BOX'}));
});


test('receipt dates use the India business day and reject invalid source timestamps',()=>{
 const r=receipt();r.sourceTimestamp='2026-12-04T18:30:00Z';assert.equal(receiptMovement(r).quantity,'5.000000');
 r.sourceTimestamp='2026-12-04T18:29:59Z';assert.throws(()=>receiptMovement(r));r.sourceTimestamp='invalid';assert.throws(()=>receiptMovement(r));
});
