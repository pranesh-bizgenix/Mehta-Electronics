import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {bulkOrderInput,createOrderBatch,orderRequestKey} from '../src/modules/billing/bulk-orders.js';
import {salesOrderSource,assertShipmentUnbilled} from '../src/modules/billing/order-source.js';
import {download,act} from '../src/modules/billing/service.js';

const owner={id:1,role:'OWNER'},batchKey=randomUUID();
const input=()=>({requestKey:batchKey,date:'2026-12-04',reason:'TEST separate order invoice drafts',orders:[{id:1,version:4}]});
function fixture(){
 const documents=[],audits=[],orders=Array.from({length:10},(_,i)=>({id:i+1,order_number:'TEST-SO-'+(i+1),customer_id:i+101,customer_name:'TEST customer '+(i+1),status:'PARTIALLY_DISPATCHED',version:4,approved_version:4,customer_status:'ACTIVE',billing_address:'TEST billing '+i,shipping_address:'TEST shipping '+i,public_snapshot:{placeOfSupply:'33',poNumber:'TEST-PO-'+i}}));
 const shipments=orders.flatMap(o=>[1,2].map(n=>({id:o.id*10+n,sales_order_id:o.id,lr_number:'TEST-LR',transporter:'TEST carrier'})));
 const db={documents,audits,orders,shipments,config:{version:1,value:{name:'TEST ONLY',address:'TEST office',terms:'TEST terms'}},sequence:0,withConnection:async fn=>fn(),exec:async()=>{},prepare:q=>({
  get:async(...a)=>{
   if(q.includes('FROM sales_orders o'))return orders.find(o=>o.id===a[0]);
   if(q.startsWith('SELECT id,payload FROM billing_documents'))return documents.find(d=>d.request_key===a[0]);
   if(q.startsWith('SELECT * FROM billing_documents'))return documents.find(d=>d.id===a[0]);
   if(q.includes('FROM billing_document_originals'))return null;
   if(q.includes('FROM billing_document_settings'))return db.config;
   if(q.startsWith('INSERT INTO billing_document_counters'))return {n:++db.sequence};
   if(q.includes('FROM crm_customer_onboarding'))return {status:'APPROVED'};
   if(q.includes('FROM customers')){const o=orders.find(o=>o.customer_id===a[0]);return {id:o?.customer_id,name:o?.customer_name,status:o?.customer_status};}
   if(q.startsWith('SELECT id FROM billing_documents'))return documents.find(d=>d.status!=='CANCELLED'&&d.id!==a[0]&&(d.shipment_id===a[2]||d.payload.sourceShipmentIds?.includes(a[2])));
   if(q.startsWith('INSERT INTO billing_documents')){const [request_key,source,customer_id,invoice_reference_id,sales_order_id,shipment_id,number,invoice_date,payload,created_by,settings_version]=a;const d={id:randomUUID(),request_key,source,customer_id,invoice_reference_id,sales_order_id,shipment_id,number,invoice_date,payload:JSON.parse(payload),created_by,settings_version,status:'DRAFT',version:1};documents.push(d);return {id:d.id};}
   return undefined;
  },
  all:async(...a)=>{
   if(q.includes('SELECT s.id,s.lr_number'))return shipments.filter(s=>s.sales_order_id===a[0]&&!documents.some(d=>d.status!=='CANCELLED'&&d.id!==a[1]&&(d.shipment_id===s.id||d.payload.sourceShipmentIds?.includes(s.id))));
   if(q.includes('FROM crm_shipment_items'))return [{id:1,item_id:1,description:'TEST supplied product',uom:'NOS',unit_price:'100',discount_percent:'10',tax_percent:'18',part_code:'TEST-CODE',hsn:'8536',quantity:String(a[0].length*2)}];
   return [];
  },
  run:async(...a)=>{if(q.startsWith('INSERT INTO audit_logs'))audits.push(a);if(q.startsWith('UPDATE billing_documents SET status=')){const row=documents.find(d=>d.id===a.at(-1));row.status=a[0];row.number=a[1];if(a[2])row.approved_by=a[3];row.version++;}}
 })};return db;
}

test('bulk input bounds, order uniqueness and versions are checked before any writes',()=>{
 for(const b of [{...input(),orders:[]},{...input(),orders:Array.from({length:11},(_,i)=>({id:i+1,version:1}))},{...input(),orders:[{id:1,version:1},{id:1,version:1}]},{...input(),orders:[{id:1,version:0}]},{...input(),date:'not-a-date'}])assert.throws(()=>bulkOrderInput(b));
 assert.equal(bulkOrderInput(input()).orders.length,1);
 assert.equal(orderRequestKey(batchKey,1),orderRequestKey(batchKey,1));assert.notEqual(orderRequestKey(batchKey,1),orderRequestKey(batchKey,2));assert.notEqual(orderRequestKey(batchKey,1),orderRequestKey(randomUUID(),1));
});
test('ten sales orders create ten separate customer-linked drafts with exact dispatch quantities and existing tax calculations',async()=>{
 const db=fixture(),b={...input(),orders:db.orders.map(o=>({id:o.id,version:o.version}))};const result=await createOrderBatch(db,owner,b);
 assert.equal(result.createdOrReused,10);assert.equal(db.documents.length,10);assert.equal(new Set(result.results.map(r=>r.invoiceId)).size,10);
 for(const d of db.documents){assert.equal(d.status,'DRAFT');assert.equal(d.number,null);assert.equal(d.customer_id,d.sales_order_id+100);assert.deepEqual(d.payload.sourceShipmentIds,[d.sales_order_id*10+1,d.sales_order_id*10+2]);assert.equal(d.payload.lines[0].quantity,'4');assert.equal(d.payload.totals.total,'424.80');assert.equal(d.payload.shipmentVersion,4);}
 assert.equal(db.audits.length,10);
 const replay=await createOrderBatch(db,owner,b);assert.deepEqual(replay.results,result.results);assert.equal(db.documents.length,10);
 const file=await download(db,owner,db.documents[0].id,{version:1,reason:'TEST preview of separate order invoice',preview:true});assert.equal(file.bytes.subarray(0,5).toString(),'%PDF-');
});
test('stale, cancelled, unapproved and undispatched orders are blocked independently without preventing valid orders',async()=>{
 const db=fixture();db.orders[1].status='CANCELLED';db.orders[2].approved_version=3;db.shipments.splice(db.shipments.findIndex(s=>s.sales_order_id===4),2);
 const b={...input(),orders:[{id:1,version:3},{id:2,version:4},{id:3,version:4},{id:4,version:4},{id:5,version:4}]};const r=await createOrderBatch(db,owner,b);
 assert.deepEqual(r.results.map(r=>r.status),['BLOCKED','BLOCKED','BLOCKED','BLOCKED','READY']);assert.equal(db.documents.length,1);
});
test('every included dispatch is protected from individual rebilling; a new key cannot reserve it twice',async()=>{
 const db=fixture();await createOrderBatch(db,owner,input());for(const sid of [11,12])await assert.rejects(()=>assertShipmentUnbilled(db,sid),/already reserved/);
 const again=await createOrderBatch(db,owner,{...input(),requestKey:randomUUID()});assert.equal(again.results[0].status,'BLOCKED');assert.equal(db.documents.length,1);
 // Issuance can re-read its own reserved dispatch set, but cannot silently add a later dispatch.
 db.shipments.push({id:13,sales_order_id:1});const source=await salesOrderSource(db,1,{shipmentIds:[11,12],invoiceId:db.documents[0].id});assert.deepEqual(source.shipmentIds,[11,12]);
 db.documents[0].status='CANCELLED';await assert.doesNotReject(()=>assertShipmentUnbilled(db,12));
});
test('a different payload with the same retry key conflicts; missing addresses never create invoices',async()=>{
 const db=fixture();await createOrderBatch(db,owner,input());const changed=await createOrderBatch(db,owner,{...input(),date:'2026-12-05'});assert.equal(changed.results[0].status,'BLOCKED');assert.equal(db.documents.length,1);
 const other=fixture();other.orders[0].shipping_address=null;const missing=await createOrderBatch(other,owner,input());assert.equal(missing.results[0].status,'BLOCKED');assert.equal(other.documents.length,0);
 const fixed=await createOrderBatch(other,owner,{...input(),orders:[{id:1,version:4,shipTo:'TEST checked delivery address'}]});assert.equal(fixed.createdOrReused,1);
});
test('sales, support and warehouse staff cannot create a financial invoice batch',async()=>{
 for(const role of ['EXECUTIVE','MANAGER','CUSTOMER_SUPPORT','STORE_STAFF'])await assert.rejects(()=>createOrderBatch(fixture(),{id:2,role},input()),{status:403});
});
test('order invoices keep independent approval and existing per-invoice issuance and numbering',async()=>{
 const db=fixture();db.config.value={...db.config.value,confirmed:true,crmIssuanceEnabled:true,irnRequired:false,prefix:'TST'};
 const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const result=await createOrderBatch(db,owner,{...input(),date,orders:[{id:1,version:4},{id:2,version:4}]});
 const numbers=[];
 for(const invoice of result.results){let row=db.documents.find(d=>d.id===invoice.invoiceId);await act(db,owner,row.id,{action:'SUBMIT',version:row.version,reason:'TEST submit'});
  await assert.rejects(()=>act(db,owner,row.id,{action:'APPROVE',version:row.version,reason:'TEST same maker'}),{status:403});
  await act(db,{id:2,role:'OWNER'},row.id,{action:'APPROVE',version:row.version,reason:'TEST independent review'});
  row=await act(db,owner,row.id,{action:'ISSUE',version:row.version,reason:'TEST fake provider-free issuance'});assert.equal(row.status,'ISSUED');numbers.push(row.number);
 }
 assert.equal(new Set(numbers).size,2);assert.match(numbers[0],/000001$/);assert.match(numbers[1],/000002$/);
});
test('a changed source order blocks issuance even after the draft has been independently approved',async()=>{
 const db=fixture();db.config.value={confirmed:true,crmIssuanceEnabled:true,irnRequired:false,prefix:'TST'};
 const result=await createOrderBatch(db,owner,input()),row=db.documents[0];row.status='APPROVED';row.approved_by=2;db.orders[0].version=5;db.orders[0].approved_version=5;
 await assert.rejects(()=>act(db,owner,result.results[0].invoiceId,{action:'ISSUE',version:row.version,reason:'TEST stale source'}),/source order changed/);assert.equal(db.sequence,0);assert.equal(row.status,'APPROVED');
});
test('retained sample sources remain previewable drafts and can never issue a real tax invoice',async()=>{
 const db=fixture();db.orders[0].public_snapshot.sampleData=true;db.config.value={confirmed:true,crmIssuanceEnabled:true,irnRequired:false,prefix:'TST'};
 await createOrderBatch(db,owner,input());const row=db.documents[0];assert.equal(row.payload.sampleData,true);row.status='APPROVED';row.approved_by=2;
 await assert.rejects(()=>act(db,owner,row.id,{action:'ISSUE',version:row.version,reason:'TEST persistent sample restriction'}),/cannot be issued as a real tax invoice/);assert.equal(db.sequence,0);
 // Older saved documents must also respect the authoritative source marker.
 delete row.payload.sampleData;
 await assert.rejects(()=>act(db,owner,row.id,{action:'ISSUE',version:row.version,reason:'TEST legacy saved sample restriction'}),/cannot be issued as a real tax invoice/);assert.equal(db.sequence,0);
});
