import {hasPermission} from '../../rbac.js';
import {conflict,forbidden,notFound,validationFailed} from '../../core/errors.js';
import {fingerprint} from '../../core/runtime.js';
import {quoteForDocument,requireQuotationApproval,quoteAction} from '../../quotation-workflow.js';
import {quotationPdf} from '../../quotation-document.js';
import {quotationSupplierTerms} from '../../quotation-supplier-terms.js';
import {orderDetail} from '../../sales-orders.js';
import {downloadSalesOrderPdf} from '../../sales-order-document.js';
import {getDocument,downloadPurchaseDocument,documentSettings,actPurchaseDocument} from '../../purchase-documents.js';
import * as billing from '../billing/service.js';
import {CollectionsService} from '../accounts/collections-service.js';
import {WarehouseService} from '../warehouse/service.js';
import {renderPdf} from '../billing/pdf.js';
import {decimal,compare} from '../../../public/money.js';
import {commercialRecordHref} from '../../../public/crm-navigation.js';

import {DOCUMENT_MAIL_TYPES} from './document-types.js';
import {INVOICE_COPY_ACTIONS} from './delivery-ownership.js';
import {replyAdministrator} from './reply-access.js';
export {DOCUMENT_MAIL_TYPES} from './document-types.js';
const safeName=value=>String(value).replace(/[^a-z0-9_-]/gi,'-').slice(0,120);
const ready=(value,message)=>{if(!value)throw conflict(message,'DOCUMENT_NOT_READY');};
const reason='Prepare verified document for an employee-reviewed email';
/** Reuses the same commercial validation and PDF exporters as the screens.
 * Never accepts file paths, URLs, arbitrary bytes, or client-provided balances. */
export class DocumentMailSources{
 constructor({db,operations,work}){Object.assign(this,{db,operations,work});this.collections=new CollectionsService({db,operations,work});this.warehouse=new WarehouseService({db});}
 async candidates(actor,purpose,search=''){
  const d=DOCUMENT_MAIL_TYPES[purpose];if(!d||!hasPermission(actor,d.permission))throw forbidden();
  const pattern='%'+String(search).slice(0,100)+'%';
  if(purpose==='QUOTATION')return this.db.prepare("SELECT quotation_id::text AS id,concat(public_snapshot->>'quotation_number',' / ',public_snapshot->>'customer_name') AS label FROM crm_quotation_workflows WHERE status IN ('APPROVED','SENT') AND concat(public_snapshot->>'quotation_number',' ',public_snapshot->>'customer_name') ILIKE ? ORDER BY updated_at DESC LIMIT 50").all(pattern);
  if(purpose==='SALES_ORDER')return this.db.prepare("SELECT sales_order_id::text AS id,concat(public_snapshot->>'order_number',' / ',public_snapshot->>'customer_name') AS label FROM crm_order_workflows WHERE status IN ('APPROVED','PARTIALLY_DISPATCHED','DISPATCHED','DELIVERED') AND concat(public_snapshot->>'order_number',' ',public_snapshot->>'customer_name') ILIKE ? ORDER BY updated_at DESC LIMIT 50").all(pattern);
  if(purpose.startsWith('SUPPLIER_'))return this.db.prepare("SELECT id::text,concat(number,' / ',payload->'supplier'->>'name') AS label FROM purchase_documents WHERE kind=? AND status IN ('APPROVED','SENT') AND concat(number,' ',payload->'supplier'->>'name') ILIKE ? ORDER BY id DESC LIMIT 50").all(purpose==='SUPPLIER_RFQ'?'RFQ':'PO',pattern);
  if(purpose==='INVOICE')return this.db.prepare("SELECT d.id::text,concat(d.number,' / ',c.name) AS label FROM billing_documents d JOIN customers c ON c.id=d.customer_id WHERE d.status='ISSUED' AND NOT EXISTS(SELECT 1 FROM crm_accounts_intakes a WHERE a.invoice_document_id=d.id AND a.customer_id=d.customer_id AND a.category='INVOICE' AND a.status<>'REJECTED' AND (nullif(a.source->>'action','') IS NULL OR a.source->>'action'=ANY(?::text[]))) AND concat(d.number,' ',c.name) ILIKE ? ORDER BY d.created_at DESC LIMIT 50").all(INVOICE_COPY_ACTIONS,pattern);
  if(purpose==='PAYMENT_CONFIRMATION')return this.db.prepare("SELECT id,label FROM (SELECT b.id::text,concat('Allocation ',b.bank_reference,' / ',c.name) AS label,b.created_at FROM crm_receipt_batches b JOIN customers c ON c.id=b.customer_id WHERE b.status='CONFIRMED' UNION ALL SELECT r.id::text,concat('Receipt ',r.reference,' / ',c.name),r.created_at FROM crm_operations r JOIN customers c ON c.id=r.customer_id WHERE r.kind='RECEIPT' AND r.status='CONFIRMED' AND NOT EXISTS(SELECT 1 FROM crm_receipt_batch_lines l WHERE l.receipt_id=r.id)) records WHERE label ILIKE ? ORDER BY created_at DESC LIMIT 50").all(pattern);
  if(purpose==='PAYMENT_REMINDER')return this.db.prepare("SELECT o.id::text,concat(o.payload->>'invoiceNumber',' / ',c.name) AS label FROM crm_operations o JOIN customers c ON c.id=o.customer_id WHERE o.kind='INVOICE' AND o.status<>'CANCELLED' AND concat(o.payload->>'invoiceNumber',' ',c.name) ILIKE ? ORDER BY o.created_at DESC LIMIT 50").all(pattern);
  if(purpose==='SUPPORT_UPDATE')return this.db.prepare("SELECT o.id::text,concat(o.reference,' / ',c.name) AS label FROM crm_operations o JOIN customers c ON c.id=o.customer_id WHERE o.kind IN ('SUPPORT','WARRANTY','RETURN') AND o.status IN ('APPROVED','RESOLVED') AND (? OR ? IN(o.owner_id,o.backup_id)) AND concat(o.reference,' ',c.name) ILIKE ? ORDER BY o.created_at DESC LIMIT 50").all(replyAdministrator(actor),actor.id,pattern);
  return this.db.prepare("SELECT s.id::text,concat(o.order_number,' / LR ',coalesce(s.lr_number,'not recorded')) AS label FROM crm_shipments s JOIN sales_orders o ON o.id=s.sales_order_id WHERE NOT s.is_deleted AND s.status IN ('DISPATCHED','DELIVERED') AND concat(o.order_number,' ',s.lr_number) ILIKE ? ORDER BY s.created_at DESC LIMIT 50").all(pattern);
 }
 async access(actor,purpose,id){
  const d=DOCUMENT_MAIL_TYPES[purpose];if(!d||!hasPermission(actor,d.permission))throw forbidden('Read access to the source document is required.');
  if(purpose==='QUOTATION')await quoteForDocument(this.db,Number(id),actor);
  else if(purpose==='SALES_ORDER')await orderDetail(this.db,Number(id),actor);
  else if(purpose==='INVOICE')await billing.detail(this.db,actor,id);
  else if(purpose==='PAYMENT_CONFIRMATION')await this.payment(actor,id);
  else if(purpose==='PAYMENT_REMINDER')await this.collections.invoice(actor,id);
  else if(purpose==='SUPPORT_UPDATE')await this.supportCase(actor,id);
  else if(purpose.startsWith('SUPPLIER_'))await getDocument(this.db,Number(id),actor);
  else if(purpose==='DISPATCH'){const row=await this.db.prepare('SELECT sales_order_id FROM crm_shipments WHERE id=? AND NOT is_deleted').get(Number(id));if(!row)throw notFound();await this.warehouse.packing(actor,row.sales_order_id);}
 }
 async payment(actor,id){
  billing.financeAccess(actor);
  if(await this.db.prepare('SELECT id FROM crm_receipt_batches WHERE id=?').get(id))return this.collections.batch(actor,id);
  const {record:receipt}=await this.operations.detail(actor,id);
  ready(receipt.kind==='RECEIPT'&&receipt.status==='CONFIRMED','Select an independently confirmed customer receipt.');
  ready(!await this.db.prepare('SELECT receipt_id FROM crm_receipt_batch_lines WHERE receipt_id=?').get(id),'This receipt belongs to an allocation batch. Use the complete payment-allocation statement.');
  return {single:true,...receipt};
 }
 async supportCase(actor,id){
  const {record}=await this.operations.detail(actor,id);
  ready(['SUPPORT','WARRANTY','RETURN'].includes(record.kind),'Choose an existing complaint, warranty or return case.');
  if(!replyAdministrator(actor)&&![record.owner_id,record.backup_id].includes(actor.id))throw forbidden('Only this support case’s assigned owner or backup may prepare its update.');
  return record;
 }
 async markSent(actor,context){
  const reason='Approved outbound draft '+context.draft_id+' accepted by the email provider';
  if(context.purpose==='QUOTATION'){
   const q=await quoteForDocument(this.db,Number(context.source_id),actor);
   if(q.status==='APPROVED')await quoteAction(this.db,q.id,{action:'SEND',version:q.version,reason},actor);
  }else if(['SUPPLIER_RFQ','SUPPLIER_PO'].includes(context.purpose)){
   const row=await getDocument(this.db,Number(context.source_id),actor);
   if(row.status==='APPROVED')await actPurchaseDocument(this.db,row.id,{action:'MARK_SENT',version:row.version,confirmSent:true,reason},actor);
  }
 }
 async resolve(actor,purpose,recordId,{render=true}={}){
  const definition=DOCUMENT_MAIL_TYPES[purpose];
  if(!definition||typeof recordId!=='string'||!(/^(?:[1-9]\d{0,12}|[a-f0-9-]{36})$/i.test(recordId)))throw validationFailed('Select an existing CRM document and message type.');
  if(!hasPermission(actor,definition.permission))throw forbidden('Permission to read the underlying document is required.');
  let record,customerId=null,vendorId=null,registeredEmails=[],files=[],facts='',number=recordId,href='',quotationId=null,salesOrderId=null,itemIds=[];
  if(purpose==='QUOTATION'){
   if(!hasPermission(actor,'quotations.send'))throw forbidden('Quotation email permission is required.');
   await requireQuotationApproval(this.db,Number(recordId));record=await quoteForDocument(this.db,Number(recordId),actor);
   ready(['APPROVED','SENT'].includes(record.status),'Approve the current quotation before preparing its email.');
   customerId=record.customerId;quotationId=record.id;number=record.quotation_number;href='/quotations/'+record.id;
   itemIds=(record.lines||[]).map(l=>l.itemId).filter(Boolean);
   facts=`Please find attached quotation ${number}. Total INR ${record.total}. The separate KGEP attachment contains supplier terms; it is not Mehta's own terms.`;
   if(render){const terms=await quotationSupplierTerms();files=[{bytes:await quotationPdf(record),filename:safeName(number)+'.pdf'},{bytes:terms.bytes,filename:terms.filename}];}
  }else if(purpose==='SALES_ORDER'){
   record=await orderDetail(this.db,Number(recordId),actor);
   ready(['APPROVED','PARTIALLY_DISPATCHED','DISPATCHED','DELIVERED'].includes(record.effectiveStatus)&&record.verification.reviewValid===true,'The sales order needs current commercial approval before confirmation.');
   customerId=record.customerId;salesOrderId=record.id;number=record.order_number;href=commercialRecordHref('orders',record.id);
   itemIds=record.lines.map(l=>l.itemId).filter(Boolean);
   facts=`Please find attached sales order ${number}, recorded against customer PO ${record.poNumber}. Please refer to the document for the approved quantities and commercial terms.`;
   if(render)files=[await downloadSalesOrderPdf(this.db,record.id,{version:record.version,reason,preview:true},actor)];
   // Approval fingerprints must not depend on the viewing employee's private
   // cost redactions or their Tally-sync permissions.
   record={...record,verification:{reviewValid:record.verification.reviewValid},tallySync:null};
  }else if(purpose==='SUPPLIER_RFQ'||purpose==='SUPPLIER_PO'){
   record=await getDocument(this.db,Number(recordId),actor);
   ready(record.kind===(purpose==='SUPPLIER_RFQ'?'RFQ':'PO')&&['APPROVED','SENT'].includes(record.status),'Select the matching approved supplier document.');
   const policy=await documentSettings(this.db),sendPermission=policy.value.documents?.[record.kind]?.send;
   ready(sendPermission&&hasPermission(actor,sendPermission),'The supplier document send permission must be configured and granted.');
   const vendor=await this.db.prepare("SELECT * FROM crm_procurement_vendors WHERE id=? AND status='ACTIVE' AND NOT is_deleted").get(record.vendor_id);
   ready(vendor,'The supplier must still be active.');vendorId=vendor.id;
   registeredEmails=[vendor.payload?.email].filter(Boolean).map(v=>String(v).trim().toLowerCase());
   record={...record,vendor};number=record.number;href=(purpose==='SUPPLIER_RFQ'?'/purchasing/rfqs':'/purchasing/purchase-orders')+'?open='+record.id;
   facts=purpose==='SUPPLIER_RFQ'?`Please provide your price, availability and delivery lead time for the items in attached RFQ ${number}. Refer to the document for the requested commercial terms.`:`Please find attached approved purchase order ${number}. Please acknowledge it and confirm your delivery commitments against the recorded terms.`;
   // Calling the existing exporter also validates its current independent approval.
   const file=await downloadPurchaseDocument(this.db,record.id,{version:record.version,reason,preview:true},actor);
   if(render)files=[{bytes:file.bytes,filename:safeName(file.number)+'.pdf'}];
  }else if(purpose==='INVOICE'){
   record=await billing.detail(this.db,actor,recordId);
   ready(record.status==='ISSUED','Only an issued invoice or independently verified original invoice copy can be emailed.');
   customerId=record.customer_id;number=record.number||recordId;href='/billing?open='+recordId;
   ready(record.source!=='TALLY'||record.original?.verified_by,'The original invoice copy requires independent verification.');
   if(render)files=[{...await billing.download(this.db,actor,recordId,{version:record.version,reason,preview:true}),financeOnly:true}];facts=`Please find attached invoice ${number}. This email provides the invoice document and does not confirm receipt of payment.`;
  }else if(purpose==='PAYMENT_CONFIRMATION'){
   record=await this.payment(actor,recordId);
   if(record.single){
    const invoice=await this.collections.invoice(actor,record.payload.invoiceId);
    ready(invoice.companyId&&invoice.invoice.customer_id===record.customer_id,'Confirm the receipt’s customer and invoice company.');
    customerId=record.customer_id;number=record.reference;href='/accounts/collections';record={...record,invoice:invoice.invoice};
    facts=`We acknowledge the independently confirmed payment of INR ${record.payload.amount}, dated ${record.payload.paymentDate}, reference ${number}, allocated to invoice ${invoice.invoice.payload.invoiceNumber}. The attached acknowledgement records this confirmed allocation; it is not a tax invoice.`;
    if(render)files=[{filename:'payment-'+safeName(number)+'.pdf',bytes:await renderPdf({title:'Payment acknowledgement',subtitle:number,sections:[{label:'Payment date',value:record.payload.paymentDate},{label:'Confirmed received INR',value:record.payload.amount},{label:'Invoice',value:invoice.invoice.payload.invoiceNumber},{label:'Basis',value:'Independently confirmed CRM receipt. This is not a tax invoice or bank settlement certificate.'}],columns:[{label:'Invoice',fraction:.6},{label:'Allocated INR',fraction:.4}],rows:[[invoice.invoice.payload.invoiceNumber,record.payload.amount]]})}];
   }else{
   ready(record.status==='CONFIRMED'&&record.lines.length&&record.lines.every(l=>l.status==='CONFIRMED'),'Payment must be independently confirmed and allocated before an acknowledgement is prepared.');
   customerId=record.customer_id;href='/accounts/collections';number=record.bank_reference;
   facts=`We acknowledge the independently confirmed payment of INR ${record.amount}, dated ${record.payment_date}, reference ${number}. The attached allocation statement identifies the invoices covered. It is not a tax invoice.`;
   if(render)files=[await this.collections.batchPdf(actor,recordId,{reason,preview:true})];
   }
  }else if(purpose==='PAYMENT_REMINDER'){
   const data=await this.collections.invoice(actor,recordId);
   ready(data.invoice.status!=='CANCELLED'&&data.companyId&&compare(decimal(data.balance.outstanding),decimal('0'))>0,'Confirm the invoice company and a positive outstanding balance before preparing a reminder.');
   const due=data.arrangements.find(a=>a.kind==='DUE_DATE'&&a.status==='ACTIVE')?.payload?.date;
   const issued=await this.db.prepare("SELECT payload->'references'->>'dueDate' AS due_date FROM billing_documents WHERE invoice_reference_id=? AND status='ISSUED' ORDER BY created_at DESC LIMIT 1").get(recordId);
   const dueDate=due||issued?.due_date;ready(dueDate,'A verified due date is required; no reminder date will be guessed.');
   customerId=data.invoice.customer_id;number=data.invoice.payload.invoiceNumber;href='/accounts/collections';
   record={invoice:data.invoice,balance:data.balance,companyId:data.companyId,dueDate};
   facts=`Our confirmed records show INR ${data.balance.outstanding} outstanding for invoice ${number}, with recorded due date ${dueDate}. Please share the payment status or remittance reference if you have already paid. This message does not assert that an unverified payment was received.`;
   if(render)files=[{filename:'outstanding-'+safeName(number)+'.pdf',bytes:await renderPdf({title:'Customer outstanding summary',subtitle:number,sections:[{label:'Invoice',value:number},{label:'Recorded due date',value:dueDate},{label:'Outstanding INR',value:data.balance.outstanding},{label:'Basis',value:'Confirmed receipts and adjustments at preparation. Email claims do not reduce the balance.'}],columns:[{label:'Invoice',fraction:.5},{label:'Outstanding INR',fraction:.5}],rows:[[number,data.balance.outstanding]]})}];
  }else if(purpose==='SUPPORT_UPDATE'){
   record=await this.supportCase(actor,recordId);
   ready(['APPROVED','RESOLVED'].includes(record.status)&&record.customer_id,'Approve or resolve the linked customer case before preparing its status document.');
   customerId=record.customer_id;number=record.reference;href='/operations?kind='+record.kind+'&open='+encodeURIComponent(recordId);
   const customer=await this.db.prepare('SELECT name FROM customers WHERE id=? AND NOT is_deleted').get(customerId);ready(customer,'The support case customer is unavailable.');record={...record,customerName:customer.name};
   const label={SUPPORT:'Complaint',WARRANTY:'Warranty claim',RETURN:'Return / replacement case'}[record.kind];
   facts=`Please find the reviewed update for ${label.toLowerCase()} ${number}. Its recorded status is ${record.status}. The attachment summarises this case only; it does not confirm an unrecorded refund, replacement dispatch or delivery date.`;
   if(render)files=[{filename:'support-update-'+safeName(number)+'.pdf',bytes:await renderPdf({title:label+' update',subtitle:number,sections:[{label:'Customer',value:customer.name},{label:'Case reference',value:number},{label:'Recorded status',value:record.status},{label:'Invoice reference',value:record.payload.invoiceReference||'Not recorded'},{label:'Product / serial reference',value:record.payload.serialNumber||record.payload.product||'Refer to reviewed case'},{label:'Scope',value:'Summary of the reviewed CRM case. This document does not itself authorise a refund or replacement movement, and it does not promise an unrecorded warranty or delivery date.'}],columns:[{label:'Case',fraction:.5},{label:'Recorded status',fraction:.5}],rows:[[number,record.status]]})}];
  }else if(purpose==='DISPATCH'){
   const shipment=await this.db.prepare('SELECT * FROM crm_shipments WHERE id=? AND NOT is_deleted').get(Number(recordId));
   if(!shipment)throw notFound('Shipment not found.');
   ready(['DISPATCHED','DELIVERED'].includes(shipment.status),'Record the dispatch before preparing a shipment update.');
   const packing=await this.warehouse.packing(actor,shipment.sales_order_id);
   const boxes=packing.boxes.filter(b=>b.shipment_id===shipment.id);
   ready(boxes.length&&boxes.every(b=>b.status==='DISPATCHED'),'Shipment-specific checked packing boxes are required before emailing packing details.');
   const order=await this.db.prepare('SELECT o.customer_id,o.order_number,c.name AS customer_name,c.shipping_address FROM sales_orders o JOIN customers c ON c.id=o.customer_id WHERE o.id=?').get(shipment.sales_order_id);
   customerId=order.customer_id;salesOrderId=shipment.sales_order_id;number=String(shipment.id);href=commercialRecordHref('orders',salesOrderId);
   const lines=await this.db.prepare('SELECT l.id,l.description,l.uom,i.part_code FROM sales_order_lines l LEFT JOIN items i ON i.id=l.item_id WHERE l.sales_order_id=? AND NOT l.is_deleted').all(salesOrderId);
   record={shipment,order,boxes,lines,items:packing.items.filter(i=>boxes.some(b=>b.id===i.box_id)),scans:packing.scans.filter(i=>boxes.some(b=>b.id===i.box_id)),allocations:packing.allocations.filter(i=>boxes.some(b=>b.id===i.box_id))};
   facts=`Shipment ${number} for sales order ${order.order_number} is recorded as ${shipment.status}. Transporter: ${shipment.transporter||'not recorded'}. LR/reference: ${shipment.lr_number||'not recorded'}. The attachment lists the recorded packing details; no live carrier tracking is implied.`;
   if(render){
    const rows=boxes.flatMap(box=>record.items.filter(item=>item.box_id===box.id).map(item=>{const line=lines.find(l=>l.id===item.order_line_id);ready(line,'A packed item no longer matches the recorded order. Review the shipment.');return [box.box_number,line.part_code||line.description,line.description,item.quantity,line.uom];}));
    // Customer-facing packing slip, not the internal warehouse/GRN trace
    // register. All boxes in this shipment share one bounded attachment.
    files.push({filename:'packing-slip-'+safeName(order.order_number)+'-'+shipment.id+'.pdf',bytes:await renderPdf({title:'Packing slip',subtitle:order.order_number+' / Shipment '+shipment.id,sections:[{label:'Customer',value:order.customer_name},{label:'Delivery address',value:order.shipping_address||'Refer to recorded order'},{label:'Transporter / LR',value:[shipment.transporter,shipment.lr_number].filter(Boolean).join(' / ')||'Not recorded'},{label:'Scope',value:'Recorded contents of this shipment only. Pending quantities from other shipments are not included.'}],columns:[{label:'Box',fraction:.12},{label:'Product',fraction:.23},{label:'Description',fraction:.39},{label:'Quantity',fraction:.16},{label:'Unit',fraction:.1}],rows})});
   }
   // Include only issued invoices bound to this exact shipment/customer.
   const invoices=await this.db.prepare("SELECT id FROM billing_documents WHERE shipment_id=? AND customer_id=? AND status='ISSUED' ORDER BY id").all(shipment.id,customerId);
   record.invoices=invoices;
   if(render&&hasPermission(actor,'collections.read')&&['OWNER','ACCOUNTS'].includes(actor.role))for(const invoice of invoices){const row=await billing.detail(this.db,actor,invoice.id);files.push({...await billing.download(this.db,actor,row.id,{version:row.version,reason,preview:true}),financeOnly:true});}
  }
  if(customerId)registeredEmails=(await this.db.prepare("SELECT DISTINCT lower(email::text) AS email FROM customer_contacts WHERE customer_id=? AND status='ACTIVE' AND NOT is_deleted AND email IS NOT NULL ORDER BY email").all(customerId)).map(r=>r.email);
  return {purpose,recordId,department:definition.department,customerId,vendorId,registeredEmails,number,href,facts,quotationId,salesOrderId,itemIds,files,sourceFingerprint:fingerprint({record,registeredEmails})};
 }
}
