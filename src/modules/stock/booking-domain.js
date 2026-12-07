import {s,validate} from '../../core/schema.js';
import {conflict,validationFailed} from '../../core/errors.js';
import {decimal,add,sub,compare,format} from '../../../public/money.js';

const quantity=s.string({pattern:/^\d{1,14}(?:\.\d{1,6})?$/});
export const bookingSchema=s.object({requestKey:s.uuid(),version:s.int({min:1}),mode:s.enum(['BOOK_AVAILABLE','WAIT_COMPLETE']),deliveryDate:s.string({pattern:/^\d{4}-\d{2}-\d{2}$/}).optional(),lines:s.array(s.object({lineId:s.id(),quantity}),{max:100}),reason:s.reason()});
export function bookingCommand(raw){
 const b=validate(bookingSchema,raw);
 if(new Set(b.lines.map(l=>l.lineId)).size!==b.lines.length)throw validationFailed('Select each order line once.');
 if(b.mode==='WAIT_COMPLETE'&&(b.lines.length||b.deliveryDate))throw validationFailed('Waiting does not reserve goods or schedule delivery.');
 if(b.mode==='BOOK_AVAILABLE'&&(!b.lines.length||!b.deliveryDate||!Number.isFinite(Date.parse(b.deliveryDate+'T00:00:00Z'))||new Date(b.deliveryDate+'T00:00:00Z').toISOString().slice(0,10)!==b.deliveryDate))throw validationFailed('Booking requires positive quantities and a valid delivery date.');
 return {...b,lines:b.lines.map(l=>({...l,quantity:format(decimal(l.quantity),6)})).sort((a,b)=>a.lineId-b.lineId)};
}
export function bookingQuantities(lines,requested,groups){
 const demands=new Map();
 for(const pick of requested){
  const line=lines.find(l=>l.id===pick.lineId);
  if(!line||compare(decimal(pick.quantity),decimal('0'))<=0||compare(decimal(pick.quantity),sub(decimal(line.ordered),decimal(line.fulfilled)))>0)throw conflict('Book a positive quantity within the pending order quantity.');
  if(line.stockBasis!=='FREE_STOCK')throw conflict('Existing native reservations must continue through their original reviewed fulfilment flow.');
  const stock=groups.find(g=>g.lineIds.includes(line.id));
  if(!stock||stock.plan.status!=='VERIFIED'||stock.pending.length||stock.legacyCount||!stock.ownership||stock.reservationIssues?.length||stock.plan.freeQuantity==null)throw conflict('Current verified stock and completed reconciliation are required before booking.');
  const key=JSON.stringify([line.item_id,line.uom]),used=add(demands.get(key)??decimal('0'),decimal(pick.quantity));demands.set(key,used);
  if(compare(used,decimal(stock.plan.freeQuantity))>0)throw conflict('Booking exceeds available stock, including other orders and repeated item lines.');
 }
 return requested;
}
export function bookingBalance(ordered,fulfilled,reserved){
 const pending=sub(decimal(ordered),decimal(fulfilled)),booked=decimal(reserved),zero=decimal('0');
 if(compare(pending,zero)<0||compare(booked,zero)<0||compare(booked,pending)>0)throw conflict('Booking quantities no longer reconcile with this order.');
 return {reservedQuantity:format(booked,6),pendingQuantity:format(pending,6),unbookedQuantity:format(sub(pending,booked),6)};
}
