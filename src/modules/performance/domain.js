import {s,validate} from '../../core/schema.js';
import {validationFailed} from '../../core/errors.js';
import {decimal,add,sub,mul,div,compare,format} from '../../../public/money.js';

const exact=s.string({pattern:/^\d{1,12}(?:\.\d{1,6})?$/}),money=s.string({pattern:/^\d{1,12}(?:\.\d{1,2})?$/});
const period={title:s.string({min:3,max:160}),from:s.date(),to:s.date()};
export const performanceSchemas={
 BUDGET:s.object({...period,measure:s.enum(['ISSUED_INVOICE_TAXABLE_INR','CONFIRMED_ORDER_TAXABLE_INR']),target:money}),
 ATTRIBUTION:s.object({basis:s.enum(['VERIFIED_CONVERSION','SALES_ONLY']).default('VERIFIED_CONVERSION'),shares:s.array(s.object({staffId:s.int({min:1,max:2147483647}),basisPoints:s.int({min:1,max:10000}),proof:s.enum(['ORIGINATOR','CONTRIBUTOR','SALES_ASSIGNMENT']),activityId:s.uuid().optional()}),{min:1,max:20})}),
 POLICY:s.object({...period,formula:s.enum(['INR_PER_VERIFIED_LEAD','PERCENT_ATTRIBUTED_ORDER_NET']),eligibility:s.enum(['VERIFIED_CONVERSION_ONLY','ALL_APPROVED_ATTRIBUTED_SALES']),rate:exact,decisionVersion:s.int({min:1}),policyReference:s.string({min:3,max:1000})})
};
export const PLANNING_NOTE='Reviewed planning and contribution records only. An assignment does not earn conversion credit. Each lead is credited once, using its first qualifying confirmed order, even when its contribution review is missing; reviewing a repeat order does not make it a new lead conversion. Attributed order sales are shown separately. Sales-only assignments earn zero lead-conversion units; only an explicitly approved eligibility policy can include them in incentive estimates. No salary, deduction, payment, message or ERP posting is created. Incentive amounts require a current independently approved policy tied to the confirmed business decision; they are estimates for review, not payroll entitlements.';
export function safePlanningText(value){if(typeof value==='string'&&/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value))throw validationFailed('Planning text contains unsupported control characters.');if(value&&typeof value==='object')for(const child of Object.values(value))safePlanningText(child);}
export function planningPayload(kind,input){
 if(!Object.hasOwn(performanceSchemas,kind))throw validationFailed('Choose budget, attribution or incentive policy.');
 const p=validate(performanceSchemas[kind],input);safePlanningText(p);
 if(kind==='ATTRIBUTION'){
  if(new Set(p.shares.map(x=>x.staffId)).size!==p.shares.length||p.shares.reduce((n,x)=>n+x.basisPoints,0)!==10000)throw validationFailed('Distinct staff shares must total exactly 100.00%.');
  if(p.basis==='SALES_ONLY'&&p.shares.some(x=>x.proof!=='SALES_ASSIGNMENT'||x.activityId)||p.basis==='VERIFIED_CONVERSION'&&p.shares.some(x=>x.proof==='SALES_ASSIGNMENT'))throw validationFailed('Sales-only assignments do not establish lead conversion evidence.');
  if(p.shares.some(x=>x.proof==='CONTRIBUTOR'&&!x.activityId||x.proof==='ORIGINATOR'&&x.activityId))throw validationFailed('Contributors require a specific recorded activity; lead originators use the original lead event.');
 }else{
  if(p.from>p.to||Date.parse(p.to)-Date.parse(p.from)>366*86400000)throw validationFailed('Choose a period of at most 366 days.');
  if(kind==='POLICY'&&p.formula==='PERCENT_ATTRIBUTED_ORDER_NET'&&compare(decimal(p.rate),decimal('100'))>0)throw validationFailed('A percentage cannot exceed 100.');
 }
 return p;
}
export function budgetComparison(target,values,{missing=0,duplicates=0}={}){
 if(typeof target!=='string'||!/^[0-9]{1,12}(?:\.[0-9]{1,2})?$/.test(target))throw validationFailed('Use an exact budget amount.');
 let total=decimal('0');for(const v of values){if(typeof v!=='string'||!/^\d{1,18}(?:\.\d{1,6})?$/.test(v))throw validationFailed('Recorded source amounts require review before comparison.');total=add(total,decimal(v));}
 const incomplete=missing>0||duplicates>0,t=decimal(target);
 return {target:format(t),actual:incomplete?null:format(total),knownSubtotal:format(total),variance:incomplete?null:format(sub(total,t)),achievement:incomplete||compare(t,decimal('0'))===0?null:format(mul(div(total,t),decimal('100'))),missing,duplicates,state:incomplete?'SOURCE_REVIEW_REQUIRED':'RECORDED_SCOPE_ONLY'};
}
export function incentiveEstimate(policy,net,leadUnits){
 if(!policy)return null;
 const p=planningPayload('POLICY',policy);
 if(typeof net!=='string'||typeof leadUnits!=='string'||compare(decimal(net),decimal('0'))<0||compare(decimal(leadUnits),decimal('0'))<0)throw validationFailed('Incentive source values must be exact non-negative decimals.');
 return format(p.formula==='INR_PER_VERIFIED_LEAD'?mul(decimal(leadUnits),decimal(p.rate)):div(mul(decimal(net),decimal(p.rate)),decimal('100')));
}
const micros=(value,exact)=>{if(exact!==undefined&&/^-?[0-9]+$/.test(String(exact)))return BigInt(exact);const date=new Date(value);if(!Number.isFinite(date.getTime()))throw validationFailed('A recorded source timestamp is missing.');const tail=String(value).match(/[.](\d{4,6})(?:Z|[+-]\d{2}:?\d{2})$/)?.[1];return BigInt(date.getTime())*1000n+BigInt(tail?tail.padEnd(6,'0').slice(3):'0');};
export function attributionProof(source,shares,activities){
 for(const share of shares){
  if(share.proof==='SALES_ASSIGNMENT'){if(source.creditBasis!=='SALES_ONLY')throw validationFailed('A sales assignment cannot earn conversion credit.');continue;}
  if(share.proof==='ORIGINATOR'){
   if(source.leadAutomated||source.leadCreatedBy!==share.staffId)throw validationFailed('Assignment or creation by an automation service is not evidence that a salesperson originated the lead.');
  }else{
   const a=activities.find(a=>a.id===share.activityId);
   if(!a||a.customer_id!==source.customerId||a.owner_id!==share.staffId||a.created_by!==share.staffId||a.status!=='ACTIVE'||!['CALL','VISIT','MEETING'].includes(a.kind)||!((a.related_kind==='ENQUIRY'&&a.related_id===source.enquiryId)||(a.related_kind==='QUOTATION'&&a.related_id===source.quotationId)||(a.related_kind==='ORDER'&&a.related_id===source.orderId))||micros(a.created_at,a.created_micro)>micros(source.confirmedAt,source.confirmedMicro)||micros(a.updated_at??a.created_at,a.updated_micro??a.created_micro)>micros(source.confirmedAt,source.confirmedMicro)||micros(a.occurred_at,a.occurred_micro)>micros(source.confirmedAt,source.confirmedMicro)||micros(a.occurred_at,a.occurred_micro)<micros(source.leadCreatedAt,source.leadCreatedMicro))throw validationFailed('Choose the staff member’s own active call, visit or meeting, linked to this conversion and recorded before order confirmation.');
  }
 }
}
