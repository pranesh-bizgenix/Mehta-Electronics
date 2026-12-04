import {id} from '../../crm-modules.js';
import {conflict,notFound} from '../../core/errors.js';
import {decimal,format,mul,div,sub} from '../../../public/money.js';

// A shipment can be represented by the legacy single-shipment column or by the
// complete shipment set on an order invoice. The existing billing lock serialises
// reservation checks and writes across both creation paths.
export async function assertShipmentUnbilled(db,shipmentId,invoiceId=null){
 const existing=await db.prepare(`SELECT id FROM billing_documents WHERE status<>'CANCELLED'
  AND (?::uuid IS NULL OR id<>?::uuid) AND (shipment_id=? OR COALESCE(payload->'sourceShipmentIds','[]'::jsonb) @> jsonb_build_array(?::integer)) LIMIT 1`)
  .get(invoiceId,invoiceId,shipmentId,shipmentId);
 if(existing)throw conflict('This dispatch is already reserved by an invoice. Review or cancel the existing draft before billing it again.');
}

export async function salesOrderSource(db,orderId,{shipmentIds,invoiceId=null,lock=false}={}){
 const order=await db.prepare(`SELECT o.id,o.order_number,w.customer_id,w.status,w.version,w.approved_version,w.public_snapshot,
  c.name AS customer_name,c.billing_address,c.shipping_address,c.status AS customer_status
  FROM sales_orders o JOIN crm_order_workflows w ON w.sales_order_id=o.id JOIN customers c ON c.id=w.customer_id
  WHERE o.id=? AND NOT o.is_deleted AND NOT w.is_deleted${lock?' FOR UPDATE OF w':''}`).get(id(orderId));
 if(!order)throw notFound('Sales order not found.');
 if(!['APPROVED','PARTIALLY_DISPATCHED','DISPATCHED','DELIVERED'].includes(order.status)||order.approved_version!==order.version)throw conflict('The sales order needs a current approval before invoicing.');
 if(order.customer_status!=='ACTIVE')throw conflict('The order customer is not active.');
 const shipments=await db.prepare(`SELECT s.id,s.lr_number,s.transporter FROM crm_shipments s WHERE s.sales_order_id=? AND NOT s.is_deleted
  AND NOT EXISTS(SELECT 1 FROM billing_documents d WHERE d.status<>'CANCELLED' AND (?::uuid IS NULL OR d.id<>?::uuid)
   AND (d.shipment_id=s.id OR COALESCE(d.payload->'sourceShipmentIds','[]'::jsonb) @> jsonb_build_array(s.id)))
  ORDER BY s.id`).all(order.id,invoiceId,invoiceId);
 const selected=shipmentIds?shipments.filter(s=>shipmentIds.includes(s.id)):shipments;
 if(!selected.length||shipmentIds&&selected.length!==shipmentIds.length)throw conflict('No unbilled dispatches remain, or a saved dispatch is no longer available.');
 const ids=selected.map(s=>s.id);
 const lines=await db.prepare(`SELECT l.id,l.item_id,l.description,l.uom,l.unit_price,l.discount_percent,l.tax_percent,i.part_code,i.hsn,sum(s.quantity)::text AS quantity
  FROM crm_shipment_items s JOIN sales_order_lines l ON l.id=s.order_line_id JOIN crm_shipments sh ON sh.id=s.shipment_id
  LEFT JOIN items i ON i.id=l.item_id WHERE s.shipment_id=ANY(?::integer[]) AND sh.sales_order_id=? AND l.sales_order_id=?
  AND NOT s.is_deleted AND l.status='ACTIVE' GROUP BY l.id,i.part_code,i.hsn ORDER BY l.position,l.id`).all(ids,order.id,order.id);
 if(!lines.length)throw conflict('The selected order has no billable dispatch lines.');
 return {order,shipmentIds:ids,shipment:{id:ids[0],sales_order_id:order.id,order_version:order.version,public_snapshot:order.public_snapshot},
  references:{salesOrderNumber:order.order_number,customerPoNumber:order.public_snapshot.poNumber||'',
   ...(selected.length===1?{consignmentNote:selected[0].lr_number,carrier:selected[0].transporter}:{})},
  lines:lines.map(l=>({code:l.part_code||String(l.item_id||l.id),description:l.description,hsn:l.hsn||'',uom:l.uom,quantity:l.quantity,
   unitPrice:format(mul(decimal(l.unit_price),div(sub(decimal('100'),decimal(l.discount_percent)),decimal('100'))),6),taxPercent:String(l.tax_percent)}))};
}
