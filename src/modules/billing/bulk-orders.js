import crypto from 'node:crypto';
import {financeAccess,create,settings} from './service.js';
import {salesOrderSource} from './order-source.js';
import {invoicePayload,text,uuid} from './domain.js';
import {id,validDate,requireCustomerBillingApproval} from '../../crm-modules.js';
import {validationFailed} from '../../core/errors.js';

export function orderRequestKey(batchKey,orderId){
 const hash=crypto.createHash('sha256').update(uuid(batchKey)+':sales-order:'+id(orderId)).digest('hex').slice(0,32);
 return `${hash.slice(0,8)}-${hash.slice(8,12)}-${hash.slice(12,16)}-${hash.slice(16,20)}-${hash.slice(20)}`;
}
export function bulkOrderInput(body){
 uuid(body.requestKey);if(!validDate(body.date))throw validationFailed('Choose a valid invoice date.');
 const reason=text(body.reason,'Reason');if(reason.length<3)throw validationFailed('Provide a reason of at least three characters.');
 if(!Array.isArray(body.orders)||!body.orders.length||body.orders.length>10)throw validationFailed('Select between 1 and 10 sales orders.');
 const ids=new Set();
 for(const order of body.orders){if(!order||typeof order!=='object')throw validationFailed('Choose valid sales orders.');const value=id(order.id);
  if(ids.has(value))throw validationFailed('Select each sales order only once.');ids.add(value);
  if(!Number.isSafeInteger(order.version)||order.version<1)throw validationFailed('Reload the current order versions.');
  for(const field of ['billTo','shipTo'])if(order[field]!==undefined)text(order[field],field,1000);
 }
 return {...body,reason};
}
export async function listOrderCandidates(db,user,{page=1,search=''}={}){
 financeAccess(user);page=Number(page);if(!Number.isSafeInteger(page)||page<1||page>100000)throw validationFailed('Invalid page.');
 if(typeof search!=='string'||search.length>100)throw validationFailed('Search must be at most 100 characters.');
 const pattern='%'+search.replace(/[\\%_]/g,'\\$&')+'%',where=`FROM sales_orders o JOIN crm_order_workflows w ON w.sales_order_id=o.id JOIN customers c ON c.id=w.customer_id
  WHERE NOT o.is_deleted AND NOT w.is_deleted AND (o.order_number ILIKE ? ESCAPE '\\' OR c.name ILIKE ? ESCAPE '\\')`;
 const total=(await db.prepare('SELECT count(*) AS n '+where).get(pattern,pattern)).n;
 const rows=await db.prepare('SELECT o.id,o.order_number,c.name AS customer_name,w.version,w.status,c.billing_address AS bill_to,c.shipping_address AS ship_to '+where+' ORDER BY o.id DESC LIMIT 10 OFFSET ?').all(pattern,pattern,(page-1)*10);
 const config=await settings(db),date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const data=[];
 for(const row of rows){try{const source=await salesOrderSource(db,row.id);await requireCustomerBillingApproval(db,source.order.customer_id);
   // Address omissions are editable in the batch form. All financial and product
   // facts must already be present on the approved, dispatched order.
   const payload=invoicePayload({date,placeOfSupply:source.order.public_snapshot.placeOfSupply,billTo:row.bill_to||'Address required',shipTo:row.ship_to||'Address required',lines:source.lines,terms:config.value.terms||'',references:source.references},{id:source.order.customer_id,name:row.customer_name},config.value);
   data.push({...row,eligible:true,dispatches:source.shipmentIds.length,lineCount:source.lines.length,total:payload.totals.total});
  }catch(error){if(![404,409,422].includes(error.status))throw error;data.push({...row,eligible:false,blocker:error.message});}}
 return {data,pagination:{page,pageSize:10,total,pages:Math.ceil(total/10)}};
}
export async function createOrderBatch(db,user,input){
 financeAccess(user,true);const body=bulkOrderInput(input),results=[];
 for(const order of body.orders){try{
   const invoice=await create(db,user,{requestKey:orderRequestKey(body.requestKey,order.id),source:'CRM',salesOrderId:order.id,orderVersion:order.version,date:body.date,
    ...(order.billTo!==undefined?{billTo:order.billTo}:{}),...(order.shipTo!==undefined?{shipTo:order.shipTo}:{}),reason:body.reason});
   results.push({orderId:id(order.id),status:'READY',invoiceId:invoice.id,invoiceStatus:invoice.status,version:invoice.version,total:invoice.payload.totals.total});
  }catch(error){if(![403,404,409,422].includes(error.status))throw error;results.push({orderId:id(order.id),status:'BLOCKED',message:error.message});}}
 return {results,createdOrReused:results.filter(r=>r.status==='READY').length};
}
