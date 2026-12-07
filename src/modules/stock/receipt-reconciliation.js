import {NotificationService,NotificationRepository} from '../notifications/notification-service.js';
import {s,validate} from '../../core/schema.js';
import {AuditRepository,TransactionRunner,fingerprint} from '../../core/runtime.js';
import {conflict,forbidden,notFound} from '../../core/errors.js';
import {hasPermission} from '../../rbac.js';
import {StockCheckRepository} from './repository.js';
import {evaluateStock,stockQuantity} from './availability.js';
import {workflowRule} from '../rules/workflow-rules.js';
import {decimal,add,compare,format} from '../../../public/money.js';

const schema=s.object({requestKey:s.uuid(),voucherRecordId:s.string({min:1,max:500}),voucherLineIndex:s.int({min:0,max:1999}).optional(),reason:s.reason()});
const inactiveFlag=v=>v!=null&&!['','no','false','0'].includes(String(v).trim().toLowerCase());
const guid=v=>typeof v==='string'&&v.trim()?v.trim().toLowerCase():null;
const master=v=>/^\d{1,20}$/.test(String(v??''))&&(typeof v!=='number'||Number.isSafeInteger(v))?BigInt(String(v)).toString():null;
const list=v=>Array.isArray(v)?v:v&&typeof v==='object'?[v]:[];
export function acceptedReceiptQuantity(grn,po,lot){
 const origin=po.lines.find(l=>l.lineKey===lot.po_line_key);
 if(!origin||origin.itemId!==lot.item_id||origin.uom!==lot.uom)throw conflict('Receipt custody must match the original supplier order item and unit.');
 const matching=new Set(po.lines.filter(l=>l.itemId===lot.item_id&&l.uom===lot.uom).map(l=>l.lineKey));
 return format(grn.lines.filter(l=>matching.has(l.poLineKey)).reduce((sum,l)=>add(sum,decimal(l.accepted)),decimal('0')),6);
}
export function receiptMovement({lot,grn,itemSource,voucher,index,sourceTimestamp}){
 const raw=voucher.raw_record?.VOUCHER??voucher.raw_record;
 if(!raw||!['Purchase','Receipt Note'].includes(raw.VOUCHERTYPENAME??raw['@_VCHTYPE'])||inactiveFlag(raw.ISCANCELLED)||inactiveFlag(raw.ISOPTIONAL))throw conflict('Select a recorded purchase or receipt-note movement, not a cancelled or optional voucher.');
 const rows=list(raw['ALLINVENTORYENTRIES.LIST']??raw['INVENTORYENTRIES.LIST']),selectedIndex=index??rows.findIndex(r=>r.STOCKITEMNAME===itemSource.name),line=rows[selectedIndex];
 let quantity=line?stockQuantity(line.ACTUALQTY,lot.uom):null;
 if(!line||line.STOCKITEMNAME!==itemSource.name||quantity===null||compare(decimal(quantity),decimal('0'))<=0)throw conflict('Receipt movement must identify the exact mapped stock item, unit and positive received quantity.');
 const sameItem=rows.filter(r=>r.STOCKITEMNAME===itemSource.name);let total=decimal('0');
 for(const row of sameItem){if(row.STOCKITEMGUID!=null&&(typeof row.STOCKITEMGUID!=='string'||typeof itemSource.guid!=='string'||row.STOCKITEMGUID.trim().toLowerCase()!==itemSource.guid.trim().toLowerCase()))throw conflict('Native receipt GUID does not match the mapped stock item.');const value=stockQuantity(row.ACTUALQTY,lot.uom);if(value===null||compare(decimal(value),decimal('0'))<=0)throw conflict('Every matching receipt line must have a positive quantity in the exact unit.');total=add(total,decimal(value));}quantity=format(total,6);
 const reference=String(grn.reference??'').trim();
 if(!reference||![raw.REFERENCE,raw.VOUCHERNUMBER].some(v=>typeof v==='string'&&v.trim()===reference))throw conflict('The retained Tally receipt reference must match the existing GRN reference exactly.');
 const date=String(raw.DATE??'').replaceAll('-','');
 const receiptDate=String(grn.receivedDate??'').replaceAll('-','');
 const observedAt=Date.parse(sourceTimestamp),receiptStart=Date.parse(date.slice(0,4)+'-'+date.slice(4,6)+'-'+date.slice(6,8)+'T00:00:00+05:30');
 if(!/^\d{8}$/.test(date)||date!==receiptDate||!Number.isFinite(observedAt)||!Number.isFinite(receiptStart)||observedAt<receiptStart)throw conflict('Receipt date and later stock source must support the same goods movement.');
 if(grn.acceptedQuantity==null||compare(decimal(quantity),decimal(grn.acceptedQuantity))!==0)throw conflict('The native movement must contain exactly the inspected accepted quantity, excluding rejected goods.');
 if(compare(decimal(lot.quantity),decimal(quantity))>0)throw conflict('Receipt custody exceeds the native movement quantity.');
 const voucherGuid=guid(raw.GUID),voucherMasterId=master(raw.MASTERID),itemGuid=guid(itemSource.guid),itemMasterId=master(itemSource.master_id);
 const identity=voucherGuid?'guid:'+voucherGuid:voucherMasterId?'master:'+voucherMasterId:null,itemIdentity=itemGuid?'guid:'+itemGuid:itemMasterId?'master:'+itemMasterId:null;
 if(!identity||!itemIdentity)throw conflict('Receipt and stock item require stable Tally GUIDs or Master IDs.');
 return {quantity,voucherLineIndex:selectedIndex,voucherGuid,voucherMasterId,itemGuid,itemMasterId,movementIdentity:fingerprint({companyId:lot.company_id,identity,item:itemIdentity,uom:lot.uom.trim().toUpperCase()}),voucherHash:fingerprint(raw)};
}

/** A posted receipt is evidence of custody, never an extra addition to Tally stock. */
export async function receiptStockIssues(db,companyId,itemId){
 const row=await db.prepare(`SELECT count(*)::integer AS n FROM crm_grns g JOIN crm_supplier_pos p ON p.id=g.supplier_po_id
 LEFT JOIN crm_order_workflows w ON w.sales_order_id=p.sales_order_id JOIN crm_procurement_vendors v ON v.id=p.vendor_id
 CROSS JOIN LATERAL jsonb_array_elements(g.payload->'lines') a
 JOIN LATERAL jsonb_array_elements(p.payload->'lines') l ON l->>'lineKey'=a->>'poLineKey'
 WHERE g.status IN ('HELD','POSTED') AND NOT g.is_deleted AND NOT p.is_deleted AND l->>'itemId'=?::text
 AND (w.public_snapshot->>'companyId'=? OR v.payload->>'sourceCompanyId'=? OR EXISTS(SELECT 1 FROM warehouse_receipt_lots z WHERE z.grn_id=g.id AND z.po_line_key=(a->>'poLineKey')::uuid AND z.company_id=?))
 AND ((g.status='HELD' AND (a->>'received')::numeric>0) OR (g.status='POSTED' AND ((a->>'accepted')::numeric=0 AND (a->>'rejected')::numeric>0 OR (a->>'accepted')::numeric>coalesce((SELECT sum(z.quantity) FROM warehouse_receipt_lots z WHERE z.grn_id=g.id AND z.po_line_key=(a->>'poLineKey')::uuid AND z.company_id=? AND z.status='AVAILABLE' AND z.source_reconciliation IS NOT NULL),0))))`).get(itemId,companyId,companyId,companyId,companyId);
 return row.n?['RECEIPT_SOURCE_RECONCILIATION_REQUIRED']:[];
}

export class ReceiptReconciliationService{
 constructor({db}){this.db=db;this.tx=new TransactionRunner(db);this.audit=new AuditRepository(db);this.repo=new StockCheckRepository(db);}
 async command(actor,id,raw){
  if(actor?.role!=='OWNER'||!hasPermission(actor,'rules.manage')||!await this.db.prepare("SELECT id FROM users WHERE id=? AND role='OWNER' AND status='ACTIVE'").get(actor.id))throw forbidden('An active Owner must independently reconcile the retained receipt source.');
  id=validate(s.uuid(),id);const b=validate(schema,raw),hash=fingerprint({id,actorId:actor.id,...b});
  return this.tx.run(actor,b.reason,async()=>{
   await this.db.prepare("SELECT pg_advisory_xact_lock(812731),pg_advisory_xact_lock(73429983),set_config('mehta.warehouse_write','authorized',true),set_config('mehta.stock_receipt_reconcile','authorized',true)").get();
   const retry=await this.db.prepare("SELECT id,source_reconciliation FROM warehouse_receipt_lots WHERE source_reconciliation->>'requestKey'=?").get(b.requestKey);
   if(retry){if(retry.id!==id||retry.source_reconciliation.requestHash!==hash)throw conflict('Reconciliation key was used for different receipt details.');return {id,replayed:true};}
   const lot=await this.db.prepare('SELECT *,quantity::text FROM warehouse_receipt_lots WHERE id=? FOR UPDATE').get(id);if(!lot)throw notFound('Receipt lot not found.');
   if(lot.status!=='AVAILABLE'||lot.source_reconciliation||lot.created_by===actor.id)throw conflict('Only independently inspected, unreconciled accepted custody can be reconciled.');
   const grn=await this.db.prepare("SELECT g.payload,p.payload AS po_payload,p.sales_order_id FROM crm_grns g JOIN crm_supplier_pos p ON p.id=g.supplier_po_id WHERE g.id=? AND g.status='POSTED' AND NOT g.is_deleted AND NOT p.is_deleted").get(lot.grn_id);
   if(!grn)throw conflict('The original goods receipt must remain posted.');
   const item=await this.repo.item(lot.item_id),source=item?await this.repo.source(lot.company_id,item):null;
   const plan=evaluateStock({source,policy:await workflowRule(this.db,'stock.availability',false),requestedQuantity:lot.quantity,basis:'FREE_STOCK',latestAttempt:await this.repo.latest(lot.company_id)});
   if(plan.status!=='VERIFIED')throw conflict('A fresh successful stock source is required.');
   const voucher=await this.db.prepare("SELECT r.record_key,r.raw_record,r.id,r.session_id FROM tally_visibility_records r JOIN tally_visibility_current_cache c ON c.record_id=r.id AND c.company_id=r.company_id AND c.entity=r.entity WHERE r.id=? AND r.company_id=? AND r.entity='vouchers'").get(b.voucherRecordId,lot.company_id);
   if(!voucher||voucher.session_id!==plan.sourceSessionId)throw conflict('Select a current retained voucher in the same company and stock snapshot.');
   const native=receiptMovement({lot,grn:{...grn.payload,acceptedQuantity:acceptedReceiptQuantity(grn.payload,grn.po_payload,lot)},itemSource:source,voucher,index:b.voucherLineIndex,sourceTimestamp:plan.sourceTimestamp});
   const prior=await this.db.prepare(`SELECT uom,sum(quantity)::text AS quantity FROM warehouse_receipt_lots WHERE company_id=? AND
    (source_reconciliation->>'movementIdentity'=? OR
     (((?::text IS NOT NULL AND source_reconciliation->>'voucherGuid'=?) OR (?::text IS NOT NULL AND source_reconciliation->>'voucherMasterId'=?)) AND
      ((?::text IS NOT NULL AND source_reconciliation->>'itemGuid'=?) OR (?::text IS NOT NULL AND source_reconciliation->>'itemMasterId'=?) OR item_id=?))) GROUP BY uom`).all(lot.company_id,native.movementIdentity,native.voucherGuid,native.voucherGuid,native.voucherMasterId,native.voucherMasterId,native.itemGuid,native.itemGuid,native.itemMasterId,native.itemMasterId,lot.item_id);
   let used=decimal('0');for(const row of prior){if(row.uom.trim().toUpperCase()!==lot.uom.trim().toUpperCase())throw conflict('Native receipt units changed; an independently reviewed conversion is required.');used=add(used,decimal(row.quantity));}
   if(compare(add(used,decimal(lot.quantity)),decimal(native.quantity))>0)throw conflict('This native receipt quantity has already been linked to other custody lots.');
   const receipt={...b,requestHash:hash,reviewerId:actor.id,voucherRecordId:voucher.id,voucherLineIndex:b.voucherLineIndex,stockRecordId:source.record_id,stockSessionId:plan.sourceSessionId,sourceTimestamp:plan.sourceTimestamp,...native,nativeQuantity:native.quantity,quantity:format(decimal(lot.quantity),6),reviewedAt:new Date().toISOString()};
   await this.db.prepare('UPDATE warehouse_receipt_lots SET source_reconciliation=?::text::jsonb WHERE id=?').run(JSON.stringify(receipt),id);
   await this.audit.record({actorId:actor.id,entity:'WAREHOUSE',recordId:id,action:'RECEIPT_SOURCE_RECONCILED',reason:b.reason,newValue:receipt});
   if(grn.sales_order_id){
    const recipients=await this.db.prepare("SELECT u.id,u.role FROM users u WHERE u.status='ACTIVE' AND (u.id=(SELECT created_by FROM crm_order_workflows WHERE sales_order_id=?) OR u.id IN (SELECT assigned_to FROM crm_sales_intakes WHERE sales_order_id=?))").all(grn.sales_order_id,grn.sales_order_id);
    const notifications=new NotificationService({repository:new NotificationRepository(this.db)});
    for(const recipient of recipients.filter(u=>hasPermission(u,'orders.read')))await notifications.notify(recipient.id,{type:'STOCK_RECEIPT_RECONCILED',title:'Receipt verified: recheck order stock',message:'Accepted goods have been matched to Tally. Open the order and recheck all quantities before booking.',entityType:'SALES_ORDER',entityId:String(grn.sales_order_id)},'receipt-source:'+id+':'+grn.sales_order_id);
   }
   return {id,replayed:false};
  });
 }
}
