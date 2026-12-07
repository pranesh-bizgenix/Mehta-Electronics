import {test} from 'node:test';
import assert from 'node:assert/strict';
import {StockBookingService} from '../src/modules/stock/booking.js';
import {ReceiptReconciliationService} from '../src/modules/stock/receipt-reconciliation.js';

function source(assigned){
 const order={id:7,sales_order_id:7,version:1,status:'APPROVED',public_snapshot:{companyId:'example-company',lines:[{id:11,itemId:3,partCode:'EXAMPLE',uom:'NOS',unitPrice:'PRIVATE_PRICE'}]}};
 return {prepare:sql=>({get:async()=>sql.includes('logistics_order_assignments')?(assigned?{id:1}:undefined):order,all:async()=>sql.includes('ordered_quantity')?[{id:11,ordered:'10',fulfilled:'2'}]:[]})};
}
test('unassigned store staff cannot read another order booking',async()=>{
 await assert.rejects(()=>new StockBookingService({db:source(false)}).balance({id:5,role:'STORE_STAFF'},7),{status:404});
});
test('assigned store staff receive operational balances without commercial fields or booking rights',async()=>{
 const data=await new StockBookingService({db:source(true)}).balance({id:5,role:'STORE_STAFF'},7);
 assert.equal(data.lines[0].pendingQuantity,'8.000000');assert.equal(data.canBook,false);assert.equal(data.canWait,false);assert.ok(!JSON.stringify(data).includes('PRIVATE_PRICE'));assert.ok(!JSON.stringify(data).includes('unitPrice'));
});
test('Accounts booking commands fail before any record can be changed',async()=>{
 const db={prepare:()=>{throw Error('No database access was expected');}};
 await assert.rejects(()=>new StockBookingService({db}).command({id:5,role:'ACCOUNTS'},7,{}),{status:403});
});
test('a claimed Owner without an active persisted Owner account cannot reconcile receipts',async()=>{
 const db={prepare:()=>({get:async()=>undefined})};
 await assert.rejects(()=>new ReceiptReconciliationService({db}).command({id:5,role:'OWNER'},'not-a-lot',{}),{status:403});
});
