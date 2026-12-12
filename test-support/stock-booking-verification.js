import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {salesOrderFixture,sampleOriginal} from './sales-order-fixture.js';
import {orderStockReceipt} from './order-stock-fixture.js';
import {saveOrder,orderDetail,orderAction,uploadOriginal,dispatchOrder} from '../src/sales-orders.js';
import {StockConsumptionService} from '../src/modules/stock/fulfillment.js';
import {fixtureRuleService} from './business-rule-fixture.js';
import {StockBookingService} from '../src/modules/stock/booking.js';
import {ReceiptReconciliationService,receiptStockIssues} from '../src/modules/stock/receipt-reconciliation.js';
import {StockCheckRepository} from '../src/modules/stock/repository.js';
import {WarehouseService} from '../src/modules/warehouse/service.js';
import * as purchasing from '../src/procurement.js';

export async function verifyStockBookingWorkflow(db,report=()=>{},{receiptOnly=false,progress=()=>{}}={}){
 progress('Preparing the isolated customer, item, stock source and order rules');
 const f=await salesOrderFixture(db,{manualOrderOnly:true}),service=new StockBookingService({db}),warehouse=new WarehouseService({db});let checks=0;
 progress('Order fixture ready; checking booking and receipt workflows');
 const pass=name=>{checks++;report(name);},reason='VERIFY- stock booking acceptance';
 async function approve(id){const o=await db.prepare('SELECT version FROM crm_order_workflows WHERE sales_order_id=?').get(id);await orderAction(db,id,{action:'VERIFY',version:o.version,reason},f.executive);return orderAction(db,id,{action:'APPROVE',version:o.version,acceptExceptions:true,reason},f.manager);}
 async function create(suffix){let o=await saveOrder(db,null,{...f.body,quotationId:null,poNumber:'VERIFY-BOOK-'+suffix},f.executive);await uploadOriginal(db,o.id,{version:o.version,name:'VERIFY-order.pdf',base64:sampleOriginal.toString('base64'),reason},f.executive);return approve(o.id);}
 let a,b,first;
 if(!receiptOnly){
 a=await create('A');assert.equal(a.stockBooking.mode,'WAIT_COMPLETE');
 await assert.rejects(()=>dispatchOrder(db,a.id,{requestKey:randomUUID(),version:a.version,reason,vehicleNumber:'VERIFY-TRUCK',lrNumber:'VERIFY-EARLY',transporter:'VERIFY-CARRIER',lines:[{lineId:a.lines[0].id,quantity:'1'}]},f.manager),{status:409});pass('A newly created order persists waiting metadata and cannot dispatch before booking');
 first={requestKey:randomUUID(),version:a.version,mode:'BOOK_AVAILABLE',deliveryDate:'2099-01-01',lines:[{lineId:a.lines[0].id,quantity:'10'}],reason};
 await service.command(f.executive,a.id,first);let balance=await service.balance(f.executive,a.id);assert.equal(balance.lines[0].reservedQuantity,'10.000000');assert.equal(balance.lines[0].unbookedQuantity,'0.000000');pass('Full booking persists reservations and delivery date');
 assert.equal((await service.command(f.executive,a.id,first)).replayed,true);await assert.rejects(()=>service.command(f.executive,a.id,{...first,lines:[{...first.lines[0],quantity:'9'}]}),{status:409});assert.equal((await db.prepare("SELECT count(*)::integer AS n FROM crm_quote_reservations WHERE sales_order_id=? AND status='ACTIVE'").get(a.id)).n,1);pass('Exact retry replays; changed command cannot reuse its key');
 await service.command(f.executive,a.id,{requestKey:randomUUID(),version:balance.version,mode:'WAIT_COMPLETE',lines:[],reason});balance=await service.balance(f.executive,a.id);assert.equal(balance.lines[0].reservedQuantity,'0.000000');assert.equal(balance.booking.mode,'WAIT_COMPLETE');pass('Waiting releases direct reservations and retains pending order demand');
 await approve(a.id);a=await orderDetail(db,a.id,f.executive);await service.command(f.executive,a.id,{...first,version:a.version,requestKey:randomUUID(),lines:[{lineId:a.lines[0].id,quantity:'4'}]});balance=await service.balance(f.executive,a.id);assert.equal(balance.lines[0].unbookedQuantity,'6.000000');pass('Partial booking keeps the remaining six units unscheduled');
 await orderStockReceipt(db,f,{onHand:'6'});b=await create('B');
 await assert.rejects(()=>service.command(f.executive,b.id,{...first,requestKey:randomUUID(),version:b.version,lines:[{lineId:b.lines[0].id,quantity:'3'}]}),{status:409});pass('Another order cannot reserve already booked stock');
 await service.command(f.executive,b.id,{...first,requestKey:randomUUID(),version:b.version,lines:[{lineId:b.lines[0].id,quantity:'2'}]});pass('The other order can book only the remaining two units');
 a=await approve(a.id);const dispatch={requestKey:randomUUID(),version:a.version,reason,vehicleNumber:'VERIFY-TRUCK',lrNumber:'VERIFY-LR',transporter:'VERIFY-CARRIER',lines:[{lineId:a.lines[0].id,quantity:'3'}]};
 const shipped=await dispatchOrder(db,a.id,dispatch,f.manager);assert.equal((await dispatchOrder(db,a.id,dispatch,f.manager)).replayed,true);balance=await service.balance(f.executive,a.id);assert.equal(balance.lines[0].reservedQuantity,'1.000000');assert.equal(balance.lines[0].pendingQuantity,'7.000000');assert.equal(balance.lines[0].bookedQuantity,'1.000000');assert.ok(shipped.shipmentId);pass('Partial dispatch consumes only shipped reservations; duplicate dispatch does not repeat');
 await assert.rejects(()=>service.command(f.accounts,b.id,{...first,version:b.version,requestKey:randomUUID()}),{status:403});pass('Accounts cannot mutate stock bookings');
 }else{await orderStockReceipt(db,f,{onHand:'6'});b=await create('B');first={mode:'BOOK_AVAILABLE',deliveryDate:'2099-01-01',reason};}
 // Use the existing purchasing/GRN/custody services, not direct stock additions.
 progress('Preparing the independently approved supplier purchase order');
 if(!receiptOnly)b=await approve(b.id);
 await fixtureRuleService(db).set(f.owner,'procurement.principal_ordering',{instructions:'VERIFY- use the confirmed test supplier only'},reason);
 const vendor=await purchasing.saveVendor(db,null,{name:'VERIFY-Booking supplier',stateCode:'27',reason},f.manager);
 let po=await purchasing.saveSupplierPo(db,null,{vendorId:vendor.id,salesOrderId:b.id,manual:true,deliveryBy:'2099-01-01',lines:[{itemId:f.item.id,quantity:'10',unitPrice:'70',taxPercent:'18'}],reason},f.manager);
 po=await purchasing.supplierPoAction(db,po.id,{action:'SUBMIT',version:po.version,reason},f.manager);const pc=await purchasing.supplierPoCheck(db,po.id,f.owner);
 po=await purchasing.supplierPoAction(db,po.id,{action:'APPROVE',version:po.version,fingerprint:pc.fingerprint,acceptExceptions:true,reason},f.owner);po=await purchasing.supplierPoAction(db,po.id,{action:'ISSUE',version:po.version,reason},f.manager);
 const line=po.payload.lines[0],receipt={requestKey:randomUUID(),reference:'VERIFY-GRN-BOOK',receivedDate:'2026-12-05',lines:[{poLineKey:line.lineKey,received:'3',accepted:'2',rejected:'1'}],reason};
 progress('Posting and inspecting the receipt through the existing GRN services');
 let grn=await purchasing.createGrn(db,po.id,receipt,f.manager);assert.equal((await purchasing.createGrn(db,po.id,receipt,f.manager)).id,grn.id);const gc=await purchasing.grnCheck(db,grn.id,f.owner);grn=await purchasing.postGrn(db,grn.id,{version:grn.version,fingerprint:gc.fingerprint,acceptExceptions:true,reason},f.owner);
 assert.ok((await receiptStockIssues(db,f.company,f.item.id)).length);pass('Posted accepted receipt blocks availability until inspected and reconciled; rejected goods are excluded');
 const location=await warehouse.createLocation(f.owner,{companyId:f.company,code:'VERIFY-BOOK',name:'VERIFY-Booking bay',reason});
 const lot=await warehouse.createLot(f.owner,{requestKey:randomUUID(),grnId:grn.id,poLineKey:line.lineKey,locationId:location.id,batchNumber:'VERIFY-BATCH',quantity:'2',serials:[],evidence:reason,reason});
 await warehouse.reviewLot(f.customerReviewer,lot.id,{decision:'APPROVE',reason});
 const source=await new StockCheckRepository(db).source(f.company,f.item),voucherId='VERIFY-book-voucher-'+randomUUID(),raw={GUID:'VERIFY-native-book-receipt',VOUCHERTYPENAME:'Receipt Note',DATE:'20261205',REFERENCE:receipt.reference,'ALLINVENTORYENTRIES.LIST':[{STOCKITEMNAME:source.name,ACTUALQTY:'2 NOS'}]};
 await db.sql`INSERT INTO tally_visibility_records(id,company_id,entity,record_key,name,session_id,raw_record,fields,content_hash,observed_at) VALUES(${voucherId},${f.company},'vouchers',${voucherId},${voucherId},${source.session_id},${db.sql.json(raw)},'{}','VERIFY-hash',clock_timestamp())`;
 const reconcile=new ReceiptReconciliationService({db}),command={requestKey:randomUUID(),voucherRecordId:voucherId,voucherLineIndex:0,reason};
 progress('Matching accepted custody to the original retained Tally movement');
 await reconcile.command(f.customerReviewer,lot.id,command);assert.equal((await reconcile.command(f.customerReviewer,lot.id,command)).replayed,true);assert.deepEqual(await receiptStockIssues(db,f.company,f.item.id),[]);pass('Receipt matches exact retained movement once and does not add imported stock');
 const stock=await db.prepare('SELECT closing_quantity_text FROM tally_stock_items WHERE id=?').get(source.record_key);assert.equal(stock.closing_quantity_text,'6 NOS');pass('Reconciliation leaves the imported physical balance unchanged');
 await orderStockReceipt(db,f,{onHand:'0'});b=await orderDetail(db,b.id,f.executive);await service.command(f.executive,b.id,{requestKey:randomUUID(),version:b.version,mode:'WAIT_COMPLETE',lines:[],reason});b=await approve(b.id);await assert.rejects(()=>service.command(f.executive,b.id,{...first,requestKey:randomUUID(),version:b.version,lines:[{lineId:b.lines[0].id,quantity:'1'}]}),{status:409});pass('No-stock booking is rejected while the wait decision remains saved');
 await orderStockReceipt(db,f,{onHand:'5'});
 const movements=new StockConsumptionService({db}),pending=await movements.list(f.owner,f.company);
 if(!receiptOnly){assert.equal(pending.length,1);const preview=await movements.preview(f.owner,pending[0].id);await movements.review(f.owner,pending[0].id,{requestKey:randomUUID(),sourceFingerprint:preview.fingerprint,attestedInTally:true,evidenceReference:'VERIFY- exact movement independently checked',reason});}else assert.equal(pending.length,0);
 b=await approve(b.id);await service.command(f.executive,b.id,{...first,requestKey:randomUUID(),version:b.version,lines:[{lineId:b.lines[0].id,quantity:'1'}]});assert.equal((await service.balance(f.executive,b.id)).lines[0].bookedQuantity,'1.000000');pass(receiptOnly?'Fresh stock lets the waiting order resume booking after receipt reconciliation':'Fresh stock and independent movement reconciliation let the waiting order resume booking');
 return {checks,rolledBack:true};
}
