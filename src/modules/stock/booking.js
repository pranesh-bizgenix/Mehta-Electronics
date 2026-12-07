import {isLogisticsRole} from '../../logistics-policy.js';
import {requireLogisticsOrder} from '../../logistics-access.js';
import {guardTallyWriteMutation,notifyTallyWrite} from '../tally-write/module.js';
import {NotificationService,NotificationRepository} from '../notifications/notification-service.js';
import {receiptStockIssues} from './receipt-reconciliation.js';
import {s,validate} from '../../core/schema.js';
import {AuditRepository,TransactionRunner,fingerprint} from '../../core/runtime.js';
import {conflict,forbidden,notFound} from '../../core/errors.js';
import {hasPermission} from '../../rbac.js';
import {orderStockEvidence,publicStockEvidence} from './fulfillment.js';
import {bookingCommand,bookingQuantities,bookingBalance} from './booking-domain.js';
import {decimal,add,sub,compare,format} from '../../../public/money.js';

export class StockBookingService{
 constructor({db}){this.db=db;this.tx=new TransactionRunner(db);this.audit=new AuditRepository(db);}
 one(sql,...p){return this.db.prepare(sql).get(...p);}
 all(sql,...p){return this.db.prepare(sql).all(...p);}
 access(actor,key){if(!hasPermission(actor,key))throw forbidden('Order stock permission is required.');}
 async order(id,{lock=false}={}){const row=await this.one(`SELECT * FROM crm_order_workflows WHERE sales_order_id=?${lock?' FOR UPDATE':''}`,validate(s.id(),id));if(!row)throw notFound('Sales order not found.');return row;}
 async balance(actor,id,{includeStock=false}={}){if(isLogisticsRole(actor))await requireLogisticsOrder(this.db,id,actor);else this.access(actor,'orders.read');const r=await this.order(id),lines=await this.all('SELECT id,ordered_quantity::text AS ordered,fulfilled_quantity::text AS fulfilled FROM sales_order_lines WHERE sales_order_id=? AND NOT is_deleted',r.sales_order_id);
  const holds=await this.all("SELECT item_id,uom,sales_order_line_id,availability_line_id,quantity::text AS quantity FROM crm_quote_reservations WHERE sales_order_id=? AND status IN ('ACTIVE','TRANSFERRED')",r.sales_order_id);
  const pools=new Map();for(const h of holds.filter(h=>!h.sales_order_line_id)){const key=JSON.stringify([h.item_id,h.uom]);pools.set(key,add(pools.get(key)??decimal('0'),decimal(h.quantity)));}
  const rows=lines.sort((a,b)=>a.id-b.id).map(l=>{const source=r.public_snapshot.lines.find(v=>v.id===l.id),key=JSON.stringify([source?.itemId,source?.uom]);const direct=holds.filter(h=>h.sales_order_line_id===l.id).reduce((sum,h)=>add(sum,decimal(h.quantity)),decimal('0'));const pool=pools.get(key)??decimal('0'),pending=sub(decimal(l.ordered),decimal(l.fulfilled)),share=compare(pool,pending)>0?pending:pool;pools.set(key,sub(pool,share));
   const reserved=format(add(direct,share),6),balance=bookingBalance(l.ordered,l.fulfilled,reserved),pick=r.public_snapshot.stockBooking?.lines.find(v=>v.lineId===l.id);let booked=decimal('0');
   if(r.public_snapshot.stockBooking?.mode==='BOOK_AVAILABLE'&&pick){booked=sub(decimal(pick.quantity),sub(decimal(l.fulfilled),decimal(pick.fulfilledAtBooking??'0')));if(compare(booked,decimal('0'))<0)booked=decimal('0');}
   return {lineId:l.id,partCode:source?.partCode,uom:source?.uom,...balance,bookedQuantity:format(booked,6),unbookedQuantity:format(sub(pending,booked),6)};
  });const stock=includeStock?publicStockEvidence(await orderStockEvidence(this.db,r)):undefined;return {companyId:r.public_snapshot.companyId,stock,orderId:r.sales_order_id,version:r.version,canBook:hasPermission(actor,'orders.update')&&['APPROVED','PARTIALLY_DISPATCHED'].includes(r.status)&&r.approved_version===r.version&&Boolean(r.approved_by),canWait:hasPermission(actor,'orders.update')&&['APPROVED','PARTIALLY_DISPATCHED','HELD'].includes(r.status),booking:r.public_snapshot.stockBooking??null,lines:rows};
 }
 async command(actor,id,raw){this.access(actor,'orders.update');id=validate(s.id(),id);const b=bookingCommand(raw),hash=fingerprint({orderId:id,actorId:actor.id,...b});return this.tx.run(actor,b.reason,async()=>{
  await this.one("SELECT pg_advisory_xact_lock(812731),set_config('mehta.order_write','authorized',true),set_config('mehta.sales_intake_write','authorized',true)");
  const replay=await this.one("SELECT sales_order_id,public_detail FROM crm_order_events WHERE action='STOCK_BOOKING' AND public_detail->>'requestKey'=?",b.requestKey);
  if(replay){if(replay.sales_order_id!==Number(id)||replay.public_detail.requestHash!==hash)throw conflict('Booking retry key was already used for another command.');return {...replay.public_detail.result,replayed:true};}
  await guardTallyWriteMutation(this.db,'SALES_ORDER',id);
  // Warehouse packing locks the order before warehouse custody. Use the same
  // order here, so a booking and a packing change cannot wait on each other.
  const r=await this.order(id,{lock:true});if(r.version!==b.version)throw conflict('Order changed. Reload before booking.');
  if(!['APPROVED','PARTIALLY_DISPATCHED','HELD'].includes(r.status))throw conflict('Book against an approved order with pending quantities.');
  if(b.mode==='BOOK_AVAILABLE'&&(r.approved_version!==r.version||!r.approved_by))throw conflict('Obtain the current order approval before booking.');
  await this.one('SELECT pg_advisory_xact_lock(73429983)');
  // A quotation already owns its allocation. Never create a second reservation.
  const quotationReserved=Boolean(await this.one("SELECT id FROM crm_quote_reservations WHERE sales_order_id=? AND availability_line_id IS NOT NULL AND status IN ('ACTIVE','TRANSFERRED') LIMIT 1",r.sales_order_id));
  if(await this.one("SELECT id FROM packing_boxes WHERE sales_order_id=? AND status IN ('DRAFT','PACKED') AND NOT is_deleted LIMIT 1",r.sales_order_id))throw conflict('Resolve open packing boxes before replacing the booking.');
  await this.db.prepare("UPDATE crm_quote_reservations SET status='RELEASED' WHERE sales_order_id=? AND sales_order_line_id IS NOT NULL AND status IN ('ACTIVE','TRANSFERRED')").run(r.sales_order_id);
  const evidence=await orderStockEvidence(this.db,r),current=await this.all('SELECT id,item_id,uom,ordered_quantity::text AS ordered,fulfilled_quantity::text AS fulfilled FROM sales_order_lines WHERE sales_order_id=? AND NOT is_deleted ORDER BY id FOR UPDATE',r.sales_order_id);
  const lines=current.map(l=>({...l,stockBasis:r.public_snapshot.lines.find(v=>v.id===l.id)?.stockBasis}));
  if(b.mode==='BOOK_AVAILABLE'){
   bookingQuantities(lines,b.lines,evidence.groups);
   for(const itemId of new Set(b.lines.map(p=>lines.find(l=>l.id===p.lineId).item_id)))if((await receiptStockIssues(this.db,evidence.company.id,itemId)).length)throw conflict('Receive, inspect and reconcile the relevant supplier goods before booking.');
   const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());if(b.deliveryDate<date)throw conflict('Delivery date cannot be before today.');
   if(!quotationReserved)for(const pick of b.lines){const line=lines.find(l=>l.id===pick.lineId),g=evidence.groups.find(g=>g.lineIds.includes(line.id));
    await this.db.prepare("INSERT INTO crm_quote_reservations(availability_line_id,sales_order_line_id,company_id,item_id,warehouse_key,uom,quantity,status,sales_order_id,source_fingerprint,created_by) VALUES(NULL,?,?,?,?,?,?,'ACTIVE',?,?,?)").run(line.id,evidence.company.id,line.item_id,'COMPANY:'+evidence.company.id,line.uom,pick.quantity,r.sales_order_id,g.plan.previewFingerprint,actor.id);
   }
  }
  const stockBooking={mode:b.mode,requestKey:b.requestKey,deliveryDate:b.deliveryDate??null,lines:b.lines.map(p=>({...p,fulfilledAtBooking:lines.find(l=>l.id===p.lineId).fulfilled})),actorId:actor.id,updatedAt:new Date().toISOString()};
  await this.db.prepare("UPDATE crm_order_workflows SET public_snapshot=jsonb_set(public_snapshot,'{stockBooking}',?::text::jsonb),version=version+1,status='HELD',approval_fingerprint=NULL,approved_by=NULL,approved_version=NULL WHERE sales_order_id=?").run(JSON.stringify(stockBooking),r.sales_order_id);
  await this.db.prepare('INSERT INTO crm_order_versions(sales_order_id,version,public_snapshot,private_snapshot,reason,created_by) VALUES(?,?,?::text::jsonb,?::text::jsonb,?,?)').run(r.sales_order_id,r.version+1,JSON.stringify({...r.public_snapshot,stockBooking}),JSON.stringify(r.private_snapshot),b.reason,actor.id);
  const result={orderId:r.sales_order_id,version:r.version+1,mode:b.mode,requiresReview:true};
  await this.db.prepare("INSERT INTO crm_order_events(sales_order_id,version,action,reason,public_detail,created_by) VALUES(?,?,'STOCK_BOOKING',?,?::text::jsonb,?)").run(r.sales_order_id,r.version+1,b.reason,JSON.stringify({requestKey:b.requestKey,requestHash:hash,result,booking:stockBooking}),actor.id);
  await this.audit.record({actorId:actor.id,entity:'SALES_ORDER_WORKFLOW',recordId:r.sales_order_id,action:'STOCK_BOOKING',reason:b.reason,newValue:stockBooking});
  const shortage=evidence.groups.some(g=>g.plan.status==='VERIFIED'&&g.plan.freeQuantity!==null&&compare(decimal(g.requestedQuantity),decimal(g.plan.freeQuantity))>0);
  const recipients=b.mode==='WAIT_COMPLETE'||shortage?(await this.all("SELECT u.id,u.role,EXISTS(SELECT 1 FROM logistics_order_assignments a WHERE a.user_id=u.id AND a.sales_order_id=? AND a.status='ACTIVE') AS assigned FROM users u WHERE u.status='ACTIVE'",r.sales_order_id)).filter(u=>hasPermission(u,'logistics.orders.read')||(u.assigned&&hasPermission(u,'logistics.orders.assigned'))||(hasPermission(u,'purchasing.write')&&hasPermission(u,'orders.read'))):[actor];
  if(!recipients.some(u=>u.id===actor.id))recipients.push(actor);
  const notifications=new NotificationService({repository:new NotificationRepository(this.db)});
  const shortageText=publicStockEvidence(evidence).filter(l=>l.shortageQuantity!==null&&compare(decimal(l.shortageQuantity),decimal('0'))>0).map(l=>`${l.partCode}: required ${l.requestedQuantity} ${l.uom}; missing ${l.shortageQuantity} ${l.uom}`).join(' | ');
  for(const recipient of recipients)await notifications.notify(recipient.id,{type:b.mode==='WAIT_COMPLETE'?'ORDER_STOCK_WAITING':shortage?'ORDER_STOCK_SHORTAGE':'ORDER_STOCK_BOOKED',title:b.mode==='WAIT_COMPLETE'||shortage?'Order needs warehouse fulfilment':'Stock booked for delivery',message:shortageText.slice(0,1000)||'Open the sales order to review its exact quantities and stock evidence.',entityType:isLogisticsRole(recipient)?'LOGISTICS_ORDER':'SALES_ORDER',entityId:String(r.sales_order_id)},'stock-booking:'+b.requestKey);
  return {...result,replayed:false};
 }).then(async result=>{if(!result.replayed)await notifyTallyWrite(this.db,'SALES_ORDER',id,actor);return result;});}
}

export async function requireBookedDispatch(db,order,picked){
 if(!order.public_snapshot.stockBooking)return;
 if(order.public_snapshot.stockBooking.mode!=='BOOK_AVAILABLE')throw conflict('This order is waiting for complete stock. Recheck and book before dispatch.');
 for(const pick of picked){
  const entry=order.public_snapshot.stockBooking.lines.find(l=>l.lineId===pick.id),current=await db.prepare('SELECT fulfilled_quantity::text AS fulfilled FROM sales_order_lines WHERE id=? AND sales_order_id=? AND NOT is_deleted').get(pick.id,order.sales_order_id);
  if(!entry||!current||compare(decimal(pick.quantity),sub(decimal(entry.quantity),sub(decimal(current.fulfilled),decimal(entry.fulfilledAtBooking??'0'))))>0)throw conflict('Dispatch exceeds the scheduled booked batch quantity.');
  const line=order.public_snapshot.lines.find(l=>l.id===pick.id),held=await db.prepare("SELECT coalesce(sum(quantity),0)::text AS quantity FROM crm_quote_reservations WHERE sales_order_id=? AND item_id=? AND uom=? AND status IN ('ACTIVE','TRANSFERRED')").get(order.sales_order_id,line.itemId,line.uom);if(compare(decimal(pick.quantity),decimal(held.quantity))>0)throw conflict('Dispatch exceeds the reserved quantity for this order line.');
 }
}
