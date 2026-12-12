import test from 'node:test';import assert from 'node:assert/strict';
import {customerPoCorrection} from '../src/modules/outbound/po-correction.js';
import {ReplyDraftService} from '../src/modules/outbound/reply-service.js';
const line={itemId:1,partCode:'SAMPLE-1',description:'Sample component',uom:'NOS',quantity:'2',unitPrice:'100',discountPercent:'10',taxPercent:'18'};
const quote={quotation_number:'SAMPLE-Q',version:3,total:'212.40',sellerState:'33',placeOfSupply:'33',lines:[line]};
const order={companyId:'sample-company',quotationId:8,poNumber:'SAMPLE-PO',poTotal:'318.60',sellerState:'33',placeOfSupply:'33',lines:[{...line,quantity:'3',unitPrice:'101'}]};
const source=()=>({department:'SALES',companyId:'sample-company',customerId:1,subject:'Sample PO',sender:'customer@example.test',inReplyTo:'<sample@example.test>',verifiedEmail:true,version:1,row:{message_type:'CUSTOMER_PO',sales_order_id:9,status:'RECEIVED'}});
function service(changeOrder={},changeQuote={}){
 const db={prepare:sql=>({get:async()=>sql.includes('FROM crm_order_workflows')?{status:'DRAFT',customer_id:1,public_snapshot:structuredClone(order),source_quote_snapshot:structuredClone(quote),source_quote_version:3,...changeOrder}:{status:'APPROVED',customer_id:1,company_id:'sample-company',version:3,...changeQuote}})};
 return new ReplyDraftService({db});
}
test('Correction uses exact saved public differences and no private commercial fields',()=>{
 const result=customerPoCorrection({...order,privateCost:'PRIVATE_COST_SHOULD_NOT_APPEAR'},quote);
 assert.match(result.body,/customer PO 3; quotation 2/);assert.match(result.body,/customer PO 101; quotation 100/);assert.match(result.body,/SAMPLE-Q, version 3/);assert.doesNotMatch(result.body,/PRIVATE_COST_SHOULD_NOT_APPEAR/);assert.match(result.body,/does not confirm acceptance/);
 assert.equal(customerPoCorrection(order,quote).fingerprint,customerPoCorrection(structuredClone(order),structuredClone(quote)).fingerprint);
 assert.notEqual(customerPoCorrection(order,quote).fingerprint,customerPoCorrection({...order,poTotal:'318.61'},quote).fingerprint);
});
test('A matching or unlinked PO cannot manufacture a correction request',()=>{
 assert.throws(()=>customerPoCorrection({...order,poTotal:quote.total,lines:[line]},quote),{code:'PO_CORRECTION_NOT_REQUIRED'});
 assert.throws(()=>customerPoCorrection(order,null),{code:'PO_CORRECTION_NOT_REQUIRED'});
});
test('Missing, extra and ambiguous items remain explicit instead of guessed matches',()=>{
 const missing=customerPoCorrection({...order,lines:[{...line,itemId:2,partCode:'SAMPLE-2'}]},quote);assert.match(missing.body,/missing or ambiguous/);assert.match(missing.body,/missing from the customer PO/);
 const ambiguous=customerPoCorrection({...order,lines:[line,line]},quote);assert.match(ambiguous.body,/missing or ambiguous/);
});
test('Unit and tax-jurisdiction differences retain both original values',()=>{
 const result=customerPoCorrection({...order,placeOfSupply:'27',lines:[{...line,uom:'BOX'}]},quote);assert.match(result.body,/customer PO BOX; quotation NOS/);assert.match(result.body,/33\/27; quotation 33\/33/);
});
test('Current approved same-company quotation resolves through the existing order link',async()=>{assert.match((await service().poCorrection(source())).body,/SAMPLE-PO/);});
test('Correction requires the Sales customer-PO source and its exact saved order',async()=>{
 for(const change of [{department:'ACCOUNTS'},{row:{message_type:'QUOTATION_REQUEST',sales_order_id:9}},{row:{message_type:'CUSTOMER_PO',sales_order_id:null}}])await assert.rejects(()=>service().poCorrection({...source(),...change}),{code:'PO_CORRECTION_SOURCE_REQUIRED'});
});
test('Cross-customer/company, cancelled or incomplete order snapshots are rejected',async()=>{
 for(const change of [{customer_id:2},{status:'CANCELLED'},{public_snapshot:{...order,companyId:'another-company'}},{source_quote_snapshot:null}])await assert.rejects(()=>service(change).poCorrection(source()),e=>e.status===409);
});
test('Unapproved, stale, other-customer or other-company quotations cannot support correction',async()=>{
 for(const change of [{status:'DRAFT'},{version:4},{customer_id:2},{company_id:'another-company'}])await assert.rejects(()=>service({},change).poCorrection(source()),{code:'PO_CORRECTION_QUOTATION_CHANGED'});
});
test('Exact template and snapshot are rechecked even before source preparation',async()=>{
 const s=service(),src=source(),current=await s.poCorrection(src),context={department:'SALES',intake_id:'sample',company_id:src.companyId,phase:'RESPONSE',manual:true,source_version:1,source_message_id:src.inReplyTo};
 s.context=async()=>context;s.source=async()=>src;s.generation=async()=>({poCorrection:{orderId:9,fingerprint:current.fingerprint}});
 const draft={id:1,category:'missing_information',customerId:1,recipients:[src.sender],cc:[],subject:'Re: Sample PO',body:current.body};
 assert.equal((await s.check(draft)).passed,true);assert.equal((await s.check({...draft,body:current.body+'\nChanged commitment'})).passed,false);
 s.generation=async()=>({poCorrection:{orderId:10,fingerprint:current.fingerprint}});assert.equal((await s.check(draft)).passed,false);
 s.generation=async()=>({poCorrection:{orderId:9,fingerprint:'old comparison'}});assert.equal((await s.check(draft)).passed,false);
});
test('A PO correction retains the existing independent-approver requirement',async()=>{
 const s=service();s.context=async()=>({phase:'RESPONSE',manual:true});s.outbound={repository:{get:async()=>({message_category:'missing_information'})}};assert.equal(await s.selfApprovalAllowed(1),false);
});
