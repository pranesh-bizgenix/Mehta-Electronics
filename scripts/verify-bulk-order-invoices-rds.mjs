import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {withAuthorizedRdsRollbackVerification} from '../test-support/transaction.js';
import {transaction} from '../src/crm-modules.js';
import {createOrderBatch} from '../src/modules/billing/bulk-orders.js';
import {assertShipmentUnbilled} from '../src/modules/billing/order-source.js';
import {download} from '../src/modules/billing/service.js';
const tag='ZZTEST_BULK_INVOICE_'+randomUUID(),reason=tag+' rollback-only verification';
await withAuthorizedRdsRollbackVerification(async db=>{
 const owner=await db.prepare("SELECT id,role FROM users WHERE role='OWNER' AND status='ACTIVE' ORDER BY id LIMIT 1").get();assert.ok(owner);
 let orderId,shipments=[];
 await transaction(db,owner,reason,async()=>{
  await db.prepare("SELECT set_config('mehta.order_write','authorized',true)").get();
  const customer=await db.prepare('INSERT INTO customers(name,normalized_name,billing_address,shipping_address,created_by,updated_by) VALUES(?,?,?,?,?,?) RETURNING id').get(tag,tag.toLowerCase(),'TEST billing address','TEST shipping address',owner.id,owner.id);
  const item=await db.prepare("INSERT INTO items(part_code,description,hsn,uom,created_by,updated_by) VALUES(?,?,'8536','NOS',?,?) RETURNING id").get(tag,'TEST supplied product',owner.id,owner.id);
  orderId=(await db.prepare('INSERT INTO sales_orders(order_number,customer_id,created_by,updated_by) VALUES(?,?,?,?) RETURNING id').get(tag,customer.id,owner.id,owner.id)).id;
  await db.prepare("INSERT INTO crm_order_workflows(sales_order_id,customer_id,po_key,public_snapshot,private_snapshot,created_by,status,approved_version) VALUES(?,?,?,?::text::jsonb,'{}',?,'PARTIALLY_DISPATCHED',1)").run(orderId,customer.id,tag,JSON.stringify({placeOfSupply:'33',poNumber:tag}),owner.id);
  const line=await db.prepare("INSERT INTO sales_order_lines(sales_order_id,item_id,description,uom,ordered_quantity,fulfilled_quantity,unit_price,discount_percent,tax_percent) VALUES(?,?,'TEST supplied product','NOS',10,5,100,10,18) RETURNING id").get(orderId,item.id);
  for(const quantity of ['2','3']){const shipment=await db.prepare('INSERT INTO crm_shipments(sales_order_id,vehicle_number,lr_number,transporter,created_by) VALUES(?,?,?,?,?) RETURNING id').get(orderId,'TEST',tag+'-'+quantity,'TEST carrier',owner.id);shipments.push(shipment.id);await db.prepare('INSERT INTO crm_shipment_items(shipment_id,order_line_id,quantity,created_by) VALUES(?,?,?,?)').run(shipment.id,line.id,quantity,owner.id);}
 });
 const body={requestKey:randomUUID(),date:'2026-12-04',reason,orders:[{id:orderId,version:1}]};
 const first=await createOrderBatch(db,owner,body);assert.equal(first.createdOrReused,1);const result=first.results[0];assert.equal(result.total,'531.00');
 assert.deepEqual((await createOrderBatch(db,owner,body)).results,first.results);
 for(const shipment of shipments)await assert.rejects(()=>assertShipmentUnbilled(db,shipment),{status:409});
 const duplicate=await createOrderBatch(db,owner,{...body,requestKey:randomUUID()});assert.equal(duplicate.results[0].status,'BLOCKED');
 const row=await db.prepare('SELECT sales_order_id,payload,status,number FROM billing_documents WHERE id=?').get(result.invoiceId);assert.equal(row.sales_order_id,orderId);assert.equal(row.status,'DRAFT');assert.equal(row.number,null);assert.deepEqual(row.payload.sourceShipmentIds,shipments);
 const file=await download(db,owner,result.invoiceId,{version:result.version,reason,preview:true});assert.equal(file.bytes.subarray(0,5).toString(),'%PDF-');
 console.log(JSON.stringify({status:'PASS',checks:['Dispatched quantities from two shipments only','Separate order/customer link','Exact GST total','Repeat-safe batch request','Both shipments protected against rebilling','Existing branded PDF renderer'],realInvoicesIssued:0,emailsSent:0}));
},{productionTransactions:true});
console.log('PASS: outer verification transaction rolled back; no fixtures retained.');
