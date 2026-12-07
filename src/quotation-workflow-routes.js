import {quotePolicy,saveQuotePolicy,quoteCost,saveQuoteCost,quoteList,quoteDetail,saveQuote,quoteAction,quoteHistory,duplicateQuote,pricingHistory,quoteForDocument,quotationEnquiry} from './quotation-workflow.js';
import {quotationPdf,quotationPrintHtml} from './quotation-document.js';
import {importQuoteCosts} from './quotation-workflow.js';
import {previewQuoteCosts} from './quotation-cost-import.js';
import {usableSetting} from './modules/decisions/service.js';
import {quotationSupplierTerms} from './quotation-supplier-terms.js';
import {writeAudit} from './db.js';
export function quotationWorkflowRoutes({db,route,json,readJson,outbound}){
 const save=(fn,code=200)=>async({req,res,params,user})=>{const b=await readJson(req);if(!b||Array.isArray(b)||typeof b!=='object')throw Object.assign(new Error('Provide a JSON object.'),{status:422});json(res,code,{data:await fn(params,b,user)});};
 return [
 route('GET','/api/crm/quotation-supplier-terms','quotations.read',async({res,user})=>{
  const file=await quotationSupplierTerms();
  await writeAudit(db,{userId:user.id,entity:'QUOTATION_SUPPLIER_TERMS',recordId:'KGEP-v1.1',action:'PDF_DOWNLOAD',reason:'Download original supplier reference terms',newValue:{sha256:file.sha256,source:'KGEP',version:'1.1'}});
  res.writeHead(200,{'content-type':'application/pdf','content-length':file.bytes.length,'content-disposition':`attachment; filename="${file.filename}"`,'cache-control':'no-store','x-content-type-options':'nosniff'});res.end(file.bytes);
 }),
 route('POST','/api/crm/quotation-cost-import/preview','quotations.cost.manage',save((p,b,u)=>previewQuoteCosts(db,b,u))),
 route('POST','/api/crm/quotation-cost-import/commit','quotations.cost.manage',save((p,b,u)=>importQuoteCosts(db,b,u,previewQuoteCosts))),
 route('GET','/api/crm/quotation-enquiries/:id','quotations.create',async({res,params,user})=>json(res,200,{data:await quotationEnquiry(db,params.id,user)})),
 route('GET','/api/crm/quotation-policy','quotations.read',async({res,user})=>{const p=await quotePolicy(db);json(res,200,{data:p?{seller_state:p.seller_state,letterhead:p.letterhead,revision:p.revision,confirmed:Boolean(await usableSetting(db,'margin.floor_percent')),...(['OWNER','MANAGER'].includes(user.role)?{floor_percent:p.floor_percent,margin_basis:p.margin_basis}:{})}:null});}),
 route('PUT','/api/crm/quotation-policy','quotations.policy.manage',save((p,b,u)=>saveQuotePolicy(db,b,u))),
 route('GET','/api/crm/quotation-policy/history','quotations.cost.read',async({res,user})=>json(res,200,{data:await pricingHistory(db,null,user)})),
 route('GET','/api/crm/quotation-costs/:id','quotations.cost.read',async({res,params,user})=>json(res,200,{data:await quoteCost(db,params.id,user)})),
 route('PUT','/api/crm/quotation-costs/:id','quotations.cost.manage',save((p,b,u)=>saveQuoteCost(db,p.id,b,u))),
 route('GET','/api/crm/quotation-costs/:id/history','quotations.cost.read',async({res,params,user})=>json(res,200,{data:await pricingHistory(db,params.id,user)})),
 route('GET','/api/crm/quotations','quotations.read',async({res,url,user})=>json(res,200,await quoteList(db,url,user))),
 route('POST','/api/crm/quotations','quotations.create',save((p,b,u)=>saveQuote(db,null,b,u),201)),
 route('GET','/api/crm/quotations/:id','quotations.read',async({res,params,user})=>json(res,200,{data:await quoteDetail(db,params.id,user)})),
 route('PUT','/api/crm/quotations/:id','quotations.update',save((p,b,u)=>saveQuote(db,p.id,b,u))),
 route('POST','/api/crm/quotations/:id/actions','quotations.read',save(async(p,b,u)=>{const data=await quoteAction(db,p.id,b,u);if(b.action==='APPROVE'&&data.status==='APPROVED'&&outbound)data.emailDraft=await outbound.documents.afterAction(u,'QUOTATION',p.id);return data;})),
 route('POST','/api/crm/quotations/:id/duplicate','quotations.create',save((p,b,u)=>duplicateQuote(db,p.id,b,u),201)),
 route('GET','/api/crm/quotations/:id/history','quotations.read',async({res,params,user})=>json(res,200,{data:await quoteHistory(db,params.id,user)})),
 ...['pdf','print'].map(kind=>route('GET',`/api/crm/quotations/:id/${kind}`,'quotations.read',async({res,params,user})=>{
 const q=await quoteForDocument(db,params.id,user),body=kind==='pdf'?await quotationPdf(q):quotationPrintHtml(q);
 res.writeHead(200,{'content-type':kind==='pdf'?'application/pdf':'text/html; charset=utf-8','cache-control':'no-store',...(kind==='pdf'?{'content-disposition':`inline; filename="${q.quotation_number}.pdf"`}:{})});res.end(body);
 }))
 ];
}
