import {OrderReconciliationService} from './tally-order-reconciliation.js';
import {listTallyOrders} from './tally-order-list.js';
import {tallyOrderDetail} from './tally-order-detail.js';
import {compareStoredOrders} from './tally-orders/stored-comparison.js';
import {downloadSalesOrderPdf} from './sales-order-document.js';
import {orderList,orderDetail,saveOrder,orderAction,orderHistory,uploadOriginal,downloadOriginal,dispatchOrder,markDelivered,logisticsSearch,orderQuoteSource} from './sales-orders.js';
const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
export function salesOrderRoutes({db,config={},route,json,readJson,outbound}){
 const body=async req=>{const b=await readJson(req);if(!b||typeof b!=='object'||Array.isArray(b))fail(422,'Provide a JSON object.');return b;};
 const save=(fn,code=200)=>async({req,res,params,user})=>json(res,code,{data:await fn(params,await body(req),user)});
 const original=shipment=>async({req,res,params,user})=>{
 if(!String(req.headers['content-type']||'').startsWith('application/json')||req.headers['content-encoding'])fail(415,'Upload an uncompressed JSON original.');
 let size=0;const chunks=[];for await(const c of req){size+=c.length;if(size>14*1024*1024)fail(413,'Original exceeds the 10 MB file limit.');chunks.push(c);}
 let b;try{b=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{fail(400,'Invalid upload JSON.');}if(!b||typeof b!=='object'||Array.isArray(b))fail(422,'Provide an upload object.');
 json(res,201,{data:await uploadOriginal(db,params.id,b,user,shipment?params.shipment:null)});
 };
 const reconciliation=new OrderReconciliationService(db);
 return [
 route('GET','/api/crm/order-comparison/status','tally.read',async({res,user})=>{
  if(!['OWNER','ACCOUNTS'].includes(user.role))fail(403,'Order comparison requires Owner or Accounts access.');
  json(res,200,{enabled:config.tallyOrderComparisonEnabled===true,readOnly:true});
 }),
 route('POST','/api/crm/order-comparison','tally.read',async({req,res,url,user})=>{
  if(!['OWNER','ACCOUNTS'].includes(user.role))fail(403,'Order comparison requires Owner or Accounts access.');
  if(!config.tallyOrderComparisonEnabled)fail(409,'Order comparison is disabled. Set TALLY_ORDER_COMPARISON_ENABLED=true to enable read-only comparisons.');
  json(res,200,await compareStoredOrders(db,url,await body(req),user));
 }),
 route('GET','/api/crm/tally-order-reconciliation','tally.read',async({res,url})=>json(res,200,await reconciliation.read(url))),
 route('POST','/api/crm/tally-order-reconciliation/compare','tally.read',async({req,res,url})=>json(res,200,await reconciliation.read(url,await body(req)))),
 route('GET','/api/crm/order-quotes/:id','orders.create',async({res,params,user})=>json(res,200,{data:await orderQuoteSource(db,params.id,user)})),
 route('GET','/api/crm/tally-orders','tally.read',async({res,url})=>json(res,200,await listTallyOrders(db,url))),
 route('GET','/api/crm/tally-orders/:id','tally.read',async({res,url,params,user})=>json(res,200,await tallyOrderDetail(db,url,params.id,user))),
 route('GET','/api/crm/orders','orders.read',async({res,url,user})=>json(res,200,await orderList(db,url,user))),
 route('POST','/api/crm/orders','orders.create',save((p,b,u)=>saveOrder(db,null,b,u),201)),
 route('GET','/api/crm/orders/:id','orders.read',async({res,params,user})=>json(res,200,{data:await orderDetail(db,params.id,user)})),
 route('POST','/api/crm/orders/:id/pdf','orders.read',async({req,res,params,user})=>{
  const b=await body(req),file=await downloadSalesOrderPdf(db,params.id,b,user);
  res.writeHead(200,{'content-type':'application/pdf','content-length':file.bytes.length,'content-disposition':`${b.preview?'inline':'attachment'}; filename="${file.filename}"`,'cache-control':'no-store','x-content-type-options':'nosniff','content-security-policy':"sandbox; default-src 'none'; frame-ancestors 'self'"});res.end(file.bytes);
 }),
 route('PUT','/api/crm/orders/:id','orders.update',save((p,b,u)=>saveOrder(db,p.id,b,u))),
 route('POST','/api/crm/orders/:id/actions','orders.read',save(async(p,b,u)=>{const data=await orderAction(db,p.id,b,u);if(b.action==='APPROVE'&&outbound)data.emailDraft=await outbound.documents.afterAction(u,'SALES_ORDER',p.id);return data;})),
 route('GET','/api/crm/orders/:id/history','orders.read',async({res,params,user})=>json(res,200,{data:await orderHistory(db,params.id,user)})),
 route('POST','/api/crm/orders/:id/po-original','orders.update',original(false)),
 route('GET','/api/crm/order-documents/:id','orders.read',async({res,params,user})=>{
 const d=await downloadOriginal(db,params.id,user);res.writeHead(200,{'content-type':d.mime_type,'content-disposition':`attachment; filename="original-${params.id}"; filename*=UTF-8''${encodeURIComponent(d.original_name)}`,'content-length':d.original_bytes.length,'cache-control':'no-store','x-content-type-options':'nosniff','content-security-policy':"sandbox; default-src 'none'"});res.end(d.original_bytes);
 }),
 route('GET','/api/crm/orders/:id/pick-list','orders.read',async({res,params,user})=>{const d=await orderDetail(db,params.id,user);json(res,200,{data:{orderNumber:d.order_number,status:d.effectiveStatus,lines:d.lines,stock:d.verification.stock}});}),
 route('POST','/api/crm/orders/:id/dispatch','orders.dispatch',save(async(p,b,u)=>{const data=await dispatchOrder(db,p.id,b,u);if(outbound&&data.shipmentId)data.emailDraft=await outbound.documents.afterAction(u,'DISPATCH',data.shipmentId);return data;},201)),
 route('POST','/api/crm/orders/:id/shipments/:shipment/proof','orders.dispatch',original(true)),
 route('POST','/api/crm/shipments/:id/deliver','orders.dispatch',save((p,b,u)=>markDelivered(db,p.id,b,u))),
 route('GET','/api/crm/logistics','orders.read',async({res,url,user})=>json(res,200,await logisticsSearch(db,url,user)))
 ];
}
