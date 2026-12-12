import {s,validate,compareDecimal} from '../../core/schema.js';
import {validationFailed} from '../../core/errors.js';

const note=s.string({min:1,max:10000,trim:false}),short=s.string({min:1,max:200});
export const addressSchema=s.object({label:s.string({min:1,max:100}),kind:s.enum(['BILLING','DELIVERY']),line1:short,line2:s.string({max:200}).optional(),city:short,stateCode:s.string({min:1,max:80}),postalCode:s.string({max:20}).optional(),countryCode:s.string({pattern:/^[A-Z]{2}$/}),contactName:s.string({max:200}).optional(),phone:s.string({max:40}).optional(),isDefault:s.bool()});
export const activitySchema=s.object({kind:s.enum(['CALL','VISIT','MEETING','NOTE']),title:short,notes:note,occurredAt:short,followUpAt:short.nullable().optional(),ownerId:s.id(),relatedKind:s.enum(['ENQUIRY','QUOTATION','ORDER']).nullable().optional(),relatedId:s.id().nullable().optional()});
export const opportunitySchema=s.object({title:short,stage:s.enum(['NEW','QUALIFIED','PROPOSAL','NEGOTIATION','WON','LOST']),expectedValue:s.string({pattern:/^\d{1,14}(?:\.\d{1,6})?$/}).nullable().optional(),expectedClose:s.date().nullable().optional(),notes:s.string({max:10000,trim:false}).optional(),ownerId:s.id(),enquiryId:s.id().nullable().optional(),quotationId:s.id().nullable().optional(),salesOrderId:s.id().nullable().optional(),closeReason:s.string({max:2000}).nullable().optional()});
export const FAVORITE_CATEGORIES=['favorite','too much favorite','too too much favorite'];
const percentage=s.decimal({min:'0',max:'100'});
const classPricing=s.object({strategy:s.enum(['RATE_CONTRACT','PRICE_LEVEL','MANUAL_REVIEW','CUSTOMER_DISCOUNT']),level:s.int({min:1,max:4}).optional()});
export const commercialSchema=s.object({classes:s.object({RATE_CONTRACT:classPricing.optional(),MEDIUM_DISCOUNT:classPricing.optional(),DEALER_NETWORK:classPricing.optional(),NEW:classPricing.optional()}).optional(),discounts:s.object({unit:s.enum(['PERCENT']),basis:s.enum(['APPROVED_LIST_PRICE']),categories:s.array(s.object({name:s.enum(FAVORITE_CATEGORIES),minimum:percentage,maximum:percentage}),{min:3,max:3})}).optional(),classification:s.object({basis:s.enum(['PO','ORDER','INVOICE','COMPLETED_ORDER']),statuses:s.array(s.string({min:1,max:40}),{min:1,max:10}),periodDays:s.int({min:1,max:36500}).nullable(),existingMinimum:s.int({min:1,max:1000000}),potentialBelow:s.int({min:1,max:1000000}).nullable()}).optional()});
export function validateCommercial(value){
 const v=validate(commercialSchema,value);
 for(const [key,p]of Object.entries(v.classes??{})){
  if((v.discounts||['PRICE_LEVEL','CUSTOMER_DISCOUNT'].includes(p.strategy))&&!p.level)throw validationFailed('Select an approved reference price level for '+key+'.');
  if(!v.discounts&&!['PRICE_LEVEL','CUSTOMER_DISCOUNT'].includes(p.strategy)&&p.level!=null)throw validationFailed('Contract/manual reference levels require explicit customer discount rules.');
  if(p.strategy==='CUSTOMER_DISCOUNT'&&!v.discounts)throw validationFailed('Configure the percentage unit and all three customer discount category ranges first.');
  if(key==='RATE_CONTRACT'&&p.strategy!=='RATE_CONTRACT')throw validationFailed('Rate-contract customers must retain exclusive approved contract pricing.');
 }
 if(v.discounts){
  const ranges=[...v.discounts.categories].sort((a,b)=>compareDecimal(a.minimum,b.minimum));
  if(new Set(ranges.map(r=>r.name)).size!==3||compareDecimal(ranges[0].minimum,'0')||compareDecimal(ranges.at(-1).maximum,'100'))throw validationFailed('Define each favorite category exactly once and cover the full 0–100 percent range.');
  for(let i=0;i<ranges.length;i++)if(compareDecimal(ranges[i].minimum,ranges[i].maximum)>=0||i&&compareDecimal(ranges[i-1].maximum,ranges[i].minimum))throw validationFailed('Discount category ranges must join without gaps or overlaps. A shared boundary belongs to the next range.');
 }
 if(v.classification?.potentialBelow!=null&&v.classification.potentialBelow<=v.classification.existingMinimum)throw validationFailed('Potential cutoff must be above the minimum count for existing customers.');
 if(v.classification){const c=v.classification,allowed={PO:['ACTIVE','ARCHIVED'],ORDER:['DRAFT','HELD','APPROVED','PARTIALLY_DISPATCHED','DISPATCHED','DELIVERED','CANCELLED'],INVOICE:['ISSUED'],COMPLETED_ORDER:['DELIVERED']}[c.basis];if(new Set(c.statuses).size!==c.statuses.length||c.statuses.some(x=>!allowed.includes(x)))throw validationFailed('Choose distinct supported history statuses for the selected basis.');
  if(c.basis==='COMPLETED_ORDER'&&(c.existingMinimum>5||c.potentialBelow!=null&&c.potentialBelow>5))throw validationFailed('Completed-order classification must allow customers with five completed orders to qualify as existing.');
 }
 return v;
}
export function discountCategory(maximum,discounts){
 if(maximum==null||!discounts)return null;
 try{discounts=validateCommercial({discounts}).discounts;maximum=validate(percentage,maximum);}catch{return null;}
 const ranges=[...discounts.categories].sort((a,b)=>compareDecimal(a.minimum,b.minimum));
 return ranges.find((r,i)=>compareDecimal(maximum,r.minimum)>=0&&(compareDecimal(maximum,r.maximum)<0||i===ranges.length-1&&compareDecimal(maximum,r.maximum)===0))?.name??null;
}
export function validateActivity(value,now=new Date()){
 const v=validate(activitySchema,value),at=new Date(v.occurredAt),follow=v.followUpAt?new Date(v.followUpAt):null;
 const zoned=x=>typeof x==='string'&&/(?:Z|[+-]\d{2}:\d{2})$/.test(x);
 if(!zoned(v.occurredAt)||!Number.isFinite(at.valueOf())||at>now)throw validationFailed('Activity time needs a valid past timestamp with timezone.');
 if(follow&&(!zoned(v.followUpAt)||!Number.isFinite(follow.valueOf())||follow<at))throw validationFailed('Follow-up must be a valid timestamp after the activity.');
 if(Boolean(v.relatedKind)!==Boolean(v.relatedId))throw validationFailed('Choose both the related record type and ID.');
 return {...v,occurredAt:at.toISOString(),followUpAt:follow?.toISOString()??null};
}
export function classifyHistory(count,policy){
 if(!policy)return {state:'NOT_CONFIGURED',classification:null,tier:null,count:null};
 const classification=count<policy.existingMinimum?'NEW':policy.potentialBelow!=null&&count<policy.potentialBelow?'POTENTIAL':'EXISTING';
 return {state:'EVALUATED',classification,tier:['PO','COMPLETED_ORDER'].includes(policy.basis)&&classification==='EXISTING'?(count<5?'EARLY_BIRD':'ELITE'):null,count};
}
