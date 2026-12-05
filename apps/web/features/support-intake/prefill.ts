import type {SupportDetail} from './api';

/** Source facts are editable proposals; no inspection or staff decision is inferred. */
export function supportCasePrefill(detail:SupportDetail,kind:string):Record<string,string>{
 const request=detail.payload.request;
 const single=(values:(string|null)[])=>{const unique=[...new Set(values.filter((v):v is string=>typeof v==='string'&&v.trim().length>0).map(v=>v.trim()))];return unique.length===1?unique[0]:'';};
 const invoice=detail.reviewedInvoice?.number??single(request.invoiceNumbers),product=single([...request.productCodes,...detail.payload.products.map(p=>p.partCode)]);
 const complaint=request.issueDescription?.trim()||detail.payload.intent.summary?.trim()||'';
 if(kind==='SUPPORT')return {orderReference:invoice,complaint};
 if(kind==='WARRANTY')return {invoiceReference:invoice,serialNumber:single(request.serialNumbers),...(detail.reviewedInvoice?.date?{purchaseDate:detail.reviewedInvoice.date}:{})};
 if(kind==='RETURN')return {invoiceReference:invoice,product,reasonForReturn:complaint,...(product&&request.quantity?{quantity:request.quantity}:{})};
 return {};
}

/** Catalogue facts are proposals, not approval or an invented quantity/price. */
export function supportSalesPrefill(detail:SupportDetail){
 const request=detail.payload.request,products=detail.payload.products;
 const codes=[...new Set([...request.productCodes,...products.map(p=>p.partCode)].filter((v):v is string=>Boolean(v)))];
 const names=[...new Set((request.productNames??[]).filter(Boolean))];
 const descriptions=codes.length?codes:names.length?names:products.length?products.map(p=>p.description||p.requestedName||request.issueDescription||detail.payload.intent.summary):[request.issueDescription||detail.payload.intent.summary];
 return {notes:[detail.payload.intent.summary,request.issueDescription].filter(Boolean).join('\n'),lines:descriptions.map(code=>{
  const matches=products.filter(p=>p.partCode===code||!codes.length&&(p.description===code||p.requestedName===code)),p=matches.length===1?matches[0]:undefined;
  const id=p?.itemId===null||p?.itemId===undefined?null:Number(p.itemId);
  return {itemId:id&&Number.isSafeInteger(id)?id:null,description:p?.description||code,quantity:descriptions.length===1?request.quantity??'':'',targetPrice:null};
 })};
}
