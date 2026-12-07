import {test} from 'node:test';
import assert from 'node:assert/strict';
import {StockBookingService} from '../src/modules/stock/booking.js';
import {ReceiptReconciliationService} from '../src/modules/stock/receipt-reconciliation.js';
import {createTallyWriteModule} from '../src/modules/tally-write/module.js';
import {bookingCommand} from '../src/modules/stock/booking-domain.js';
import {fingerprint} from '../src/core/runtime.js';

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

test('booking reuses the existing in-flight Tally guard before reservation changes',async()=>{
 const db={prepare:()=>({get:async()=>undefined,run:async()=>{throw Error('Reservation writes must not run');}})};
 const module=createTallyWriteModule({db,route:()=>({}),json:()=>{},readJson:()=>{},readConnectorJson:()=>{}});
 module.service.master=true;module.service.config=async kind=>{assert.equal(kind,'SALES_ORDER');return {master_enabled:true,enabled:true,paused:false};};
 module.service.one=async(sql,kind,id)=>{assert.ok(sql.includes('tw_outbox'));assert.equal(kind,'SALES_ORDER');assert.equal(id,'7');return {id:'in-flight'};};
 const booking=new StockBookingService({db});booking.tx.run=async(actor,reason,fn)=>fn();
 await assert.rejects(()=>booking.command({id:5,role:'OWNER'},7,{requestKey:'11111111-1111-4111-8111-111111111111',version:1,mode:'WAIT_COMPLETE',lines:[],reason:'Review in-flight source'}),error=>error.status===409&&error.message.includes('in flight'));
});

test('an exact booking replay does not repeat Tally producer or source checks',async()=>{
 const actor={id:5,role:'OWNER'},body={requestKey:'11111111-1111-4111-8111-111111111111',version:1,mode:'WAIT_COMPLETE',lines:[],reason:'Retained booking receipt'};
 const receipt={sales_order_id:7,public_detail:{requestHash:fingerprint({orderId:7,actorId:5,...bookingCommand(body)}),result:{orderId:7,version:2,mode:'WAIT_COMPLETE'}}};
 const db={prepare:sql=>({get:async()=>sql.includes('public_detail')?receipt:undefined})};
 const module=createTallyWriteModule({db,route:()=>({}),json:()=>{},readJson:()=>{},readConnectorJson:()=>{}});module.service.master=true;
 module.service.config=async()=>{throw Error('An exact retry must not repeat producer or mutation checks');};
 const booking=new StockBookingService({db});booking.tx.run=async(actor,reason,fn)=>fn();
 assert.deepEqual(await booking.command(actor,7,body),{orderId:7,version:2,mode:'WAIT_COMPLETE',replayed:true});
});
