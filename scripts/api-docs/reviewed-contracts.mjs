// Documentation-only canonical input shapes reviewed against the service code.
// Do not use these as runtime validators or replace configured business gates.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {root} from './registry.mjs';

export const reviewedSourceFingerprints={
  'src/modules/stock/receipt-reconciliation.js':'e55462871381749a09351d9a7a5d6aed3992746fdd589d9601dde6f302474efc',
  'src/modules/stock/booking-domain.js':'51fc4eb2c6a3251bee16954019120c225cbea79cb0c28a2c47a998d59fcdd2ab',
  'src/crm-modules.js':'a3d8092005877bf74bd902d4973e7f9cda91fade3c325084fa4522b3563cc5b3',
  'src/quotation-workflow.js':'0e4230fb6e9d7841f10ae34db8cbb6d942c3ab10f49df7b77eef75ebdaaba879',
  'src/quotation-approvals.js':'ed27ea8732e83600af6c475f609cb738b15d1262097f1859e6aaf41434a69be1',
  'src/sales-orders.js':'a4322551ddbc6891640d9dfe6057a1cfd698fc841a640ec6f176995ed0aaf3c6',
  'public/quotation-request.js':'d0e0e7f1e0bc43f8af38c286f544acca64fd024fa2dc23d324a618be8dbb754c',
  'public/quotation-math.js':'60215473cd60f13cffd1541c6a86d34464ac8e08dddb0cd797f1a8c18e291a5d'
};
export function assertReviewedSources(){
  for(const [file,expected]of Object.entries(reviewedSourceFingerprints)){
    const actual=crypto.createHash('sha256').update(fs.readFileSync(path.join(root,file),'utf8').replaceAll('\r\n','\n')).digest('hex');
    if(actual!==expected)throw Error('Reviewed API contract source changed: '+file+'. Review the canonical contract and update its fingerprint; do not blindly refresh it.');
  }
}

const text=max=>({type:'string',maxLength:max});
const identifier={type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER,description:'Actual authorised CRM record ID. The service also accepts a digit-only string.'};
const version={type:'integer',minimum:1,description:'Current integer version from the latest record detail. A stale version returns 409.'};
const uuid={type:'string',format:'uuid'};
const date={type:'string',format:'date'};
const decimal=(whole=12)=>({type:'string',pattern:'^\\d{1,'+whole+'}(?:\\.\\d{1,6})?$',description:'Canonical non-negative exact decimal string; no sign, exponent or grouping separator.'});
const quantity={...decimal(),pattern:'^(?!0+(?:\\.0+)?$)\\d{1,12}(?:\\.\\d{1,6})?$',description:'Positive exact quantity; zero is rejected.'};
const percent={...decimal(),'x-decimal-maximum':'100',description:'Exact percentage from 0 to 100 inclusive, verified by service arithmetic.'};
const reason={type:'string',minLength:3,maxLength:2000,description:'Trimmed, meaningful action reason. Whitespace alone is invalid.'};
const object=(properties,required=[])=>({type:'object',properties,...(required.length?{required}:{}),additionalProperties:true});
const envelope={type:'object',required:['data'],properties:{data:{description:'Service result. Business fields, role redaction and conditional data remain defined by the service.'}}};
const state={type:'string',pattern:'^(0[1-9]|[12][0-9]|3[0-8])$',description:'Two-digit place-of-supply code 01â€“38 for this standard domestic workflow.'};

const contact=object({id:identifier,name:{...text(200),minLength:1},designation:{...text(200),nullable:true},email:{type:'string',nullable:true,maxLength:254,pattern:'^(?:$|[^\\s@]+@[^\\s@]+\\.[^\\s@]+)$'},phone:{...text(60),nullable:true},isPrimary:{type:'boolean'}},['name']);
const customerFields={
  name:{...text(200),minLength:1},customerCode:{...text(100),nullable:true},
  gstin:{...text(15),nullable:true,description:'Empty/null or canonical GSTIN. Normalised to uppercase; must agree with stateCode when both are present.'},
  stateCode:{...text(2),nullable:true,description:'Empty/null or a valid state code (01â€“38, 97, 99); can be derived from GSTIN.'},
  pan:{...text(20),nullable:true,description:'Empty/null or a ten-character PAN; normalised to uppercase.'},
  creditLimit:decimal(14),creditDays:{type:'integer',minimum:0,maximum:3650},ownerId:identifier,
  backupOwnerId:{...identifier,nullable:true,description:'Active staff ID, different from the account owner. May be null.'},
  status:{type:'string',enum:['ACTIVE','INACTIVE','ON_HOLD']},
  billingAddress:{...text(4000),nullable:true},shippingAddress:{...text(4000),nullable:true},city:{...text(200),nullable:true},state:{...text(200),nullable:true},pincode:{...text(20),nullable:true},notes:{...text(4000),nullable:true},
  paymentTerms:{...text(2000),nullable:true},territory:{...text(200),nullable:true},dealership:{...text(500),nullable:true},
  brandRelationships:{type:'array',nullable:true,maxItems:50,items:{...text(200),minLength:1}},
  companyId:{oneOf:[{...uuid,nullable:true},{type:'string',enum:['']}],description:'Provide together with an exact tallyName; clearing an existing link requires both fields empty.'},
  tallyName:{...text(1000),nullable:true},
  contacts:{type:'array',maxItems:50,items:contact,description:'When supplied, replaces the active contact set. Omission preserves contacts; [] archives all existing contacts. At most one isPrimary=true. Existing contact IDs must belong to this customer.'},
  duplicateReviewReason:{...text(1000),minLength:1,description:'Required when duplicate candidates are found; the server checks the actual matches.'},
  reason:{...text(1000),description:'Optional on create; a nonblank reason is mandatory on edits.'}
};
const quoteRequest=object({reference:text(200),quantityInstructions:text(1000),quantityConfirmed:{type:'boolean'},customerTerms:text(4000),termsConfirmed:{type:'boolean'},referenceOnly:{type:'boolean',description:'Development reference only; true is rejected in production. It cannot be submitted, approved or issued.'},referenceDate:{...text(10),description:'Valid historical date required only for development reference pricing.'}});
const lineRequest=object(Object.fromEntries(Object.entries({sourceLine:100,tag:200,make:100,requestedSpecification:1000,availability:300,availabilityAsOf:10,availabilitySource:300,leadTime:300}).map(([k,v])=>[k,text(v)])));
lineRequest.description='An availability statement requires a valid nonfuture availabilityAsOf and a nonblank availabilitySource; dates/sources without a statement are rejected.';
const quoteLine=object({itemId:identifier,description:text(1000),quantity,unitPrice:decimal(),discountPercent:percent,taxPercent:percent,sourceLineId:{...text(100),minLength:1},requestDetails:lineRequest,pricingSelection:object({level:{type:'integer',minimum:1,maximum:4},fingerprint:{type:'string',pattern:'^[a-f0-9]{64}$'}},['level','fingerprint']),customerPricing:{type:'object',additionalProperties:true,description:'Use the exact binding returned by the customer pricing preview. Its current source and customer/company binding are revalidated by the service.'}},['itemId','quantity','unitPrice']);
const quoteFields={customerId:identifier,companyId:{...uuid,nullable:true},enquiryId:{...identifier,nullable:true},validUntil:date,placeOfSupply:{...state,description:'Can be omitted only when the service derives it from the customer state/GSTIN.'},supplyType:{type:'string',enum:['DOMESTIC_STANDARD']},lines:{type:'array',minItems:1,maxItems:100,items:quoteLine},request:quoteRequest,terms:text(10000),notes:text(10000),reason,version};
const quoteRequired=['customerId','validUntil','supplyType','lines','reason'];
const quoteAction=object({action:{type:'string',enum:['SUBMIT','APPROVE','RETURN','SEND','WON','LOST','EXPIRE','CANCEL']},version,reason,requestKey:uuid,roundId:uuid,stageId:uuid,overrideFloor:{type:'boolean'},ownerSelfApproval:{type:'boolean'}},['action','version','reason']);
quoteAction.description='Actions depend on the current state and configured approval plan. Multi-stage APPROVE requires requestKey, roundId and stageId from the current review. APPROVE rejects unsupported fields. Owner self-approval acknowledgement never grants authority by itself. SEND here marks the quotation sent; it does not itself perform SMTP delivery. Configured customer ceilings include reductions embedded in fixed net rates and are rechecked before submission, approval and sending, including older managed drafts. A ceiling is never automatically granted as a discount.';
const orderLine=object({partCode:{...text(200),minLength:1},itemId:identifier,description:text(1000),uom:{...text(30),description:'Required if no active matching item supplies the UOM.'},quantity,unitPrice:decimal(),discountPercent:percent,taxPercent:percent,customerPricing:{type:'object',additionalProperties:true,description:'Retain the exact current customer-pricing binding, when required.'}},['partCode','quantity','unitPrice']);
const orderFields={customerId:identifier,quotationId:{...identifier,nullable:true},poNumber:{...text(100),minLength:1},poDate:date,promisedDate:{...date,nullable:true},placeOfSupply:state,supplyType:{type:'string',enum:['DOMESTIC_STANDARD']},poTotal:{type:'string',pattern:'^\\d+(?:\\.\\d{1,2})?$',description:'Declared non-negative PO total with at most two decimal places. Compared with calculated totals during verification.'},lines:{type:'array',minItems:1,maxItems:100,items:orderLine},notes:text(10000),reason,version};
const orderRequired=['customerId','poNumber','poDate','placeOfSupply','supplyType','poTotal','lines','reason'];
const orderAction=object({action:{type:'string',enum:['VERIFY','APPROVE','CANCEL']},version,reason,acceptExceptions:{type:'boolean',description:'Required true when an eligible reviewer explicitly accepts the listed reviewable exceptions; it cannot override nonreviewable gates.'}},['action','version','reason']);
const upload=object({name:{...text(200),minLength:1,pattern:'^[^\\u0000-\\u001f\\\\/]+$'},base64:{type:'string',format:'byte',minLength:4,maxLength:13981016,description:'Canonical base64, decoded size 1 byteâ€“10 MB. Bytes must have a valid PDF, PNG or JPEG signature; MIME/extension claims are not trusted.'},version,reason},['name','base64','version','reason']);

const reviewed=new Map();
const add=(method,route,body,status,notes,source)=>reviewed.set(method+' '+route,{body,status,response:envelope,notes,source});
const customerNote='New records enter PENDING_APPROVAL. A different eligible reviewer must approve onboarding. Duplicate matches require a review reason. Existing owner/backup/contact/link checks apply.';
add('POST','/api/crm/customers',object(customerFields,['name','creditLimit','creditDays','ownerId']),201,customerNote,'src/crm-modules.js');
add('PATCH','/api/crm/customers/:id',object({...customerFields,ownerId:{...identifier,nullable:true},reason:{...text(1000),minLength:1}},['reason']),200,customerNote+' Editing resubmits onboarding for review. Omitted editable fields are retained unless a documented replacement operation is supplied.','src/crm-modules.js');
add('POST','/api/crm/customers/:id/onboarding-decision',object({decision:{type:'string',enum:['APPROVE','REJECT']},version,reason:{...text(1000),minLength:1}},['decision','version','reason']),200,'Requires customers.approve. Creator, submitter and last editor cannot decide their own pending onboarding review.','src/crm-modules.js');
const partMapping=object({itemId:identifier,customerPartNumber:{...text(200),minLength:1},status:{type:'string',enum:['ACTIVE','INACTIVE','ARCHIVED']},reason:{...text(1000),minLength:1}},['itemId','customerPartNumber']);
add('POST','/api/crm/customers/:id/part-mappings',partMapping,201,'Existing customer/item and active-state rules apply. Creation reason is optional.','src/crm-modules.js');
add('PATCH','/api/crm/customers/:id/part-mappings/:mapping',{...partMapping,required:[...partMapping.required,'reason']},200,'This is a full mapping edit despite PATCH: itemId and customerPartNumber remain required. The mapping must belong to the customer.','src/crm-modules.js');
add('POST','/api/crm/quotations',object(quoteFields,quoteRequired),201,'Requires an active quotable customer, current handler access and configured quotation policy. Each line uses an active CRM item. Customer pricing, current contracts, tax treatment and source identity are revalidated. Company discount setup requires each customer ceiling, explicit unit/basis/category ranges and an approved reference level; missing setup or excess effective discount holds the draft.','src/quotation-workflow.js');
add('PUT','/api/crm/quotations/:id',object(quoteFields,[...quoteRequired,'version']),200,'Full draft revision. Supply the latest version; sent/terminal quotations must be duplicated. The saved company/source identity and transferred availability reservations restrict edits.','src/quotation-workflow.js');
add('POST','/api/crm/quotations/:id/actions',quoteAction,200,quoteAction.description,'src/quotation-workflow.js');
add('POST','/api/crm/quotations/:id/duplicate',object({reason,validUntil:date,terms:text(10000),notes:text(10000)},['reason']),201,'Creates a fresh draft using current costs/policy and the source customer/lines. Approval is never copied; source quantity/terms confirmations reset. Optional overrides are still validated by saveQuote.','src/quotation-workflow.js');
add('POST','/api/crm/orders',object(orderFields,orderRequired),201,'Requires approved customer onboarding and current commercial policy. Customer+PO identity must be unique; an optional quotation must be current, approved and belong to the same customer. New orders start with a server-owned waiting booking state. Verification does not reserve or dispatch goods; a booked batch is required before dispatch.','src/sales-orders.js');
add('PUT','/api/crm/orders/:id',object(orderFields,[...orderRequired,'version']),200,'Full revision with current version. Customer and PO identity cannot change; dispatched/terminal state and current stock/Tally write guards restrict changes. An active booked batch must be returned to waiting before an otherwise editable order is revised. Waiting metadata is retained; dispatched orders remain immutable.','src/sales-orders.js');
add('POST','/api/crm/orders/:id/actions',orderAction,200,'VERIFY moves the current order into review. APPROVE requires an eligible reviewer different from its creator/last version author, original PO evidence and all nonreviewable price/stock/credit gates. CANCEL is blocked after dispatch.','src/sales-orders.js');
for(const route of ['/api/crm/orders/:id/po-original','/api/crm/orders/:id/shipments/:shipment/proof','/api/crm/logistics/orders/:id/shipments/:shipment/proof'])add('POST',route,upload,201,'Uncompressed application/json upload, not multipart/form-data. Use the latest order version. Customer PO originals become immutable after dispatch; delivery-proof upload must reference a shipment belonging to this order.','src/sales-orders.js');


add('POST','/api/crm/orders/:id/stock-booking',object({requestKey:uuid,version,mode:{type:'string',enum:['BOOK_AVAILABLE','WAIT_COMPLETE']},deliveryDate:date,lines:{type:'array',maxItems:100,items:object({lineId:identifier,quantity:decimal(14)},['lineId','quantity'])},reason:{...reason,maxLength:1000}},['requestKey','version','mode','lines','reason']),200,'BOOK_AVAILABLE requires a valid non-past deliveryDate and distinct positive pending line quantities. WAIT_COMPLETE requires empty lines and no deliveryDate. Server locks, source evidence, company, receipt reconciliation and exact aggregate capacity are rechecked. Existing quotation reservations are reused. A saved choice requires renewed order review. An exact retry replays; changed reuse conflicts.','src/modules/stock/booking-domain.js');
add('POST','/api/crm/warehouse/lots/:id/reconcile-source',object({requestKey:uuid,voucherRecordId:{type:'string',minLength:1,maxLength:500},voucherLineIndex:{type:'integer',minimum:0,maximum:1999},reason:{...reason,maxLength:1000}},['requestKey','voucherRecordId','reason']),200,'Active independent Owner and rules.manage required. The native item line is matched exactly when voucherLineIndex is omitted; an explicit index is zero-based. Match inspected accepted custody with the exact current same-company Tally receipt reference, item, unit, date, native accepted quantity and stock snapshot. Never increases imported stock. Duplicate native allocations and mismatched retry keys are blocked.','src/modules/stock/receipt-reconciliation.js');

export function reviewedContract(method,route){return reviewed.get(method+' '+route);}
