import type {SupportDetail} from './api';

/** Source facts are editable proposals; no inspection or staff decision is inferred. */
export function supportCasePrefill(detail:SupportDetail,kind:string):Record<string,string>{
 const request=detail.payload.request;
 const single=(values:(string|null)[])=>{const unique=[...new Set(values.filter((v):v is string=>typeof v==='string'&&v.trim().length>0).map(v=>v.trim()))];return unique.length===1?unique[0]:'';};
 const invoice=detail.reviewedInvoice?.number??single(request.invoiceNumbers),product=single([...request.productCodes,...detail.payload.products.map(p=>p.partCode)]);
 const complaint=request.issueDescription?.trim()||detail.payload.intent.summary?.trim()||'';
 if(kind==='SUPPORT')return {orderReference:invoice,complaint};
 if(kind==='WARRANTY')return {invoiceReference:invoice,serialNumber:single(request.serialNumbers),...(detail.reviewedInvoice?.date?{purchaseDate:detail.reviewedInvoice.date}:{})};
 if(kind==='RETURN')return {invoiceReference:invoice,product,reasonForReturn:complaint};
 return {};
}
