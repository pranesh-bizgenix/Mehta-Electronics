import {conflict} from '../../core/errors.js';
import {fingerprint} from '../../core/runtime.js';
import {s,validate} from '../../core/schema.js';
import {decimal,compare,format,mul,sub,div} from '../../../public/money.js';
import {resolveQuotationLevel,pricingToday} from '../pricing/quotation-source.js';
import {discountCategory} from './domain.js';

export async function customerCommercialContext(db,customerId,companyId){
 const controls=await db.prepare("SELECT pricing_class,version,to_jsonb(c)->>'max_discount' AS max_discount FROM crm_customer_controls c WHERE customer_id=?").get(customerId);
 const policy=companyId?await db.prepare('SELECT version,value FROM crm_customer_commercial_policies WHERE company_id=?').get(companyId):null;
 const settings=policy?.value.discounts;
 const context={pricingClass:controls?.pricing_class??null,controlVersion:controls?.version??0,companyId:companyId??null,policyVersion:policy?.version??0,strategy:policy?.value.classes?.[controls?.pricing_class]??(controls?.pricing_class==='RATE_CONTRACT'?{strategy:'RATE_CONTRACT'}:null)};
 // Preserve legacy fingerprints until this company/customer explicitly opts in.
 if(settings||controls?.max_discount!=null||context.strategy?.strategy==='CUSTOMER_DISCOUNT')context.customerDiscount={maximum:controls?.max_discount??null,unit:settings?.unit??null,basis:settings?.basis??null,category:discountCategory(controls?.max_discount,settings)};
 return context;
}

function requireDiscountSetup(context){
 const cap=context.customerDiscount;if(!cap)return;
 if(cap.unit!=='PERCENT'||cap.basis!=='APPROVED_LIST_PRICE'||cap.maximum==null||!cap.category)throw conflict('Owner/Admin must confirm the percentage unit, approved list-price basis, category ranges and the maximum for this customer before quoting.','CUSTOMER_DISCOUNT_NOT_CONFIGURED');
 validate(s.decimal({min:'0',max:'100'}),cap.maximum);
 if(!context.pricingClass||!context.strategy?.level)throw conflict('Select the customer pricing class and its approved reference level. No default price basis is assumed.','CUSTOMER_DISCOUNT_BASE_REQUIRED');
}

async function resolvePricing(db,customerId,line,at,context){
 requireDiscountSetup(context);
 if(!context.pricingClass)return {state:'UNCLASSIFIED',context};
 if(!context.strategy||!context.companyId&&context.strategy.strategy!=='RATE_CONTRACT')throw conflict('Customer pricing class has no confirmed company pricing strategy. Configure it in Customer 360.','CUSTOMER_PRICING_NOT_CONFIGURED');
 const {strategy,level}=context.strategy;
 if(!['RATE_CONTRACT','PRICE_LEVEL','CUSTOMER_DISCOUNT','MANUAL_REVIEW'].includes(strategy)||context.pricingClass==='RATE_CONTRACT'&&strategy!=='RATE_CONTRACT')throw conflict('This customer pricing strategy is not valid. Owner/Admin must review its company configuration.','CUSTOMER_PRICING_NOT_CONFIGURED');
 await db.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?,73429932))').get(`${customerId}:${line.itemId}`);
 const agreements=await db.prepare("SELECT id,quantity::text AS quantity,unit_price::text AS unit_price FROM crm_customer_rate_contracts WHERE customer_id=? AND item_id=? AND status='APPROVED' AND NOT is_deleted AND valid_from<=?::date AND valid_to>=?::date").all(customerId,line.itemId,at,at);
 const cap=context.customerDiscount;
 if(strategy==='MANUAL_REVIEW'&&!agreements.length&&!cap)return {state:'MANUAL_REVIEW',context,fingerprint:fingerprint(context)};
 let unitPrice,source,reference,state='RESOLVED';
 if(strategy==='RATE_CONTRACT'||agreements.length){
  const rows=await db.prepare("SELECT id,unit_price::text AS unit_price FROM crm_customer_rate_contracts WHERE customer_id=? AND item_id=? AND quantity=?::numeric AND status='APPROVED' AND NOT is_deleted AND valid_from<=?::date AND valid_to>=?::date").all(customerId,line.itemId,line.quantity,at,at);
  if(rows.length!==1)throw conflict('Exactly one approved customer contract must cover this item, quantity and date.','RATE_CONTRACT_MISSING');
  unitPrice=rows[0].unit_price;source={contractId:rows[0].id};
  if(cap){reference=await resolveQuotationLevel(db,level,line.itemId,line.quantity,at);source={...source,referenceLevel:level,referenceFingerprint:reference.fingerprint};}
 }else{
  reference=await resolveQuotationLevel(db,level,line.itemId,line.quantity,at);
  source={level:reference.level,fingerprint:reference.fingerprint};
  if(strategy==='MANUAL_REVIEW')state='MANUAL_REVIEW';
  else if(strategy==='CUSTOMER_DISCOUNT')unitPrice=reference.referenceUnitPrice;
  else unitPrice=reference.unitPrice;
 }
 const result={state,context,...(unitPrice==null?{}:{unitPrice}),discountPercent:'0',source};
 if(cap){
  if(reference?.referenceUnitPrice==null||compare(decimal(reference.referenceUnitPrice),decimal('0'))<=0)throw conflict('A positive approved list-price reference is required. Item-specific exceptions need an approved policy.','CUSTOMER_DISCOUNT_BASE_REQUIRED');
  result.referenceUnitPrice=reference.referenceUnitPrice;
  result.minimumUnitPrice=format(mul(decimal(reference.referenceUnitPrice),div(sub(decimal('100'),decimal(cap.maximum)),decimal('100'))),6);
  if(unitPrice!=null)assertCustomerDiscount(result,{unitPrice,discountPercent:'0'});
 }
 result.fingerprint=fingerprint({context,itemId:line.itemId,quantity:format(decimal(line.quantity),6),...(unitPrice==null?{}:{unitPrice}),source,...(cap?{referenceUnitPrice:result.referenceUnitPrice}:{})});
 return result;
}

export async function resolveCustomerPricing(db,customerId,companyId,line,at=pricingToday()){
 return resolvePricing(db,customerId,line,at,await customerCommercialContext(db,customerId,companyId));
}

export function assertCustomerDiscount(current,line){
 const cap=current.context.customerDiscount;if(!cap)return;
 const discount=validate(s.decimal({min:'0',max:'100'}),line.discountPercent??'0');
 const price=validate(s.decimal({min:'0'}),line.unitPrice);
 if(compare(decimal(discount),decimal(cap.maximum))>0)throw conflict('The quotation discount exceeds the approved maximum for this customer.','CUSTOMER_DISCOUNT_EXCEEDED');
 const net=format(mul(decimal(price),div(sub(decimal('100'),decimal(discount)),decimal('100'))),6);
 if(compare(decimal(net),decimal(current.minimumUnitPrice))<0)throw conflict('The total discount, including any reduction already built into the price, exceeds the approved maximum for this customer.','CUSTOMER_DISCOUNT_EXCEEDED');
}

export async function bindCustomerPricing(db,customerId,companyId,line,at=pricingToday(),{discountOnly=false}={}){
 const context=await customerCommercialContext(db,customerId,companyId);
 if(discountOnly&&!context.customerDiscount)return null;
 const current=await resolvePricing(db,customerId,line,at,context);
 if(current.state==='UNCLASSIFIED'){if(line.customerPricing)throw conflict('Customer pricing class changed. Refresh pricing and revise the draft.','CUSTOMER_PRICING_CHANGED');return null;}
 if(current.context.customerDiscount){validate(s.decimal({min:'0'}),line.unitPrice);validate(s.decimal({min:'0',max:'100'}),line.discountPercent??'0');}
 if(current.state==='RESOLVED'){
  if(current.context.strategy?.strategy==='CUSTOMER_DISCOUNT'&&!current.source.contractId){
   if(compare(decimal(line.unitPrice),decimal(current.unitPrice))!==0)throw conflict('Use the current approved list price before applying the customer discount.','CUSTOMER_DISCOUNT_BASE_REQUIRED');
  }else if(compare(decimal(line.unitPrice),decimal(current.unitPrice))!==0||compare(decimal(line.discountPercent??'0'),decimal('0'))!==0)throw conflict('Apply the approved customer net price without another discount.','CUSTOMER_NET_PRICE_REQUIRED');
 }
 assertCustomerDiscount(current,line);
 if(line.customerPricing&&line.customerPricing.fingerprint!==current.fingerprint)throw conflict('Refresh and apply current customer pricing before saving, approving or sending.','CUSTOMER_PRICING_CHANGED');
 return {fingerprint:current.fingerprint,pricingClass:current.context.pricingClass,policyVersion:current.context.policyVersion,state:current.state};
}

// Unmanaged historical quotations lack a verified company/price binding and
// approval evidence. Keep them readable; do not use legacy writes to bypass
// newly configured discounts. Call inside the existing write transaction.
export async function requireLegacyDiscountReview(db,customerId){
 await db.prepare('SELECT pg_advisory_xact_lock(812731)').get();
 const row=await db.prepare(`SELECT to_jsonb(c)->>'max_discount' AS maximum,
  EXISTS(SELECT 1 FROM crm_customer_commercial_policies r WHERE
   (p.company_id IS NULL OR r.company_id=p.company_id)
   AND r.value->'discounts' IS NOT NULL AND r.value->'discounts'<>'null'::jsonb) AS configured
  FROM customers x LEFT JOIN crm_customer_controls c ON c.customer_id=x.id
  LEFT JOIN crm_customer_profiles p ON p.customer_id=x.id WHERE x.id=?`).get(customerId);
 if(row?.maximum!=null||row?.configured)throw conflict('This historical quotation has no current discount and approval binding. Use the current quotation workflow to review its company, prices and customer ceiling before revising, sending or creating an order.','CUSTOMER_DISCOUNT_WORKFLOW_REQUIRED');
}
