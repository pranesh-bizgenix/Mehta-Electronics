import test from 'node:test';
import assert from 'node:assert/strict';
import {validateCommercial,discountCategory} from '../src/modules/customers/domain.js';
import {resolveCustomerPricing,bindCustomerPricing,customerCommercialContext,requireLegacyDiscountReview} from '../src/modules/customers/commercial.js';
import {OperationsService} from '../src/modules/operations/operations-service.js';
import {OperationsRepository} from '../src/modules/operations/operations-repository.js';
import {CustomerManagementService} from '../src/modules/customers/service.js';

const discounts={unit:'PERCENT',basis:'APPROVED_LIST_PRICE',categories:[{name:'favorite',minimum:'0',maximum:'10'},{name:'too much favorite',minimum:'10',maximum:'20'},{name:'too too much favorite',minimum:'20',maximum:'100'}]};
const policy=()=>({classes:{NEW:{strategy:'CUSTOMER_DISCOUNT',level:2}},discounts:structuredClone(discounts)});
test('Guarded schema rollout preserves ordinary customer changes and blocks new ceilings until installed',async()=>{
 for(const ready of [false,true]){
  let write;
  const repository=new OperationsRepository({prepare:sql=>({get:async(...args)=>{
   if(sql.startsWith('SELECT EXISTS'))return {ready};write={sql,args};return {customer_id:1};
  }})});
  await repository.saveControls(1,'NEW',false,'SAMPLE unchanged pricing',1,'NEW',null);
  assert.equal(write.sql.includes('max_discount'),ready);assert.equal(write.args.length,ready?7:6);
  if(ready){await repository.saveControls(1,'NEW',false,'SAMPLE explicit limit',1,'NEW','25');assert.equal(write.args[6],'25');}
  else await assert.rejects(()=>repository.saveControls(1,'NEW',false,'SAMPLE blocked limit',1,'NEW','25'),{code:'CUSTOMER_DISCOUNT_UPGRADE_REQUIRED'});
 }
});
function source({maximum='20.000000',calculation='LIST_ONLY',strategy='CUSTOMER_DISCOUNT',revision=1,contract=false,contractPrice='60.123456',pricingClass='NEW',configured=true,referencePrice='100.123456',referenceLevel=2,lineDiscount='10'}={}){
 return {prepare:sql=>({all:async()=>contract?[{id:'SAMPLE_CONTRACT',unit_price:contractPrice,quantity:'1'}]:[],get:async()=>{
  if(sql.includes('crm_customer_controls'))return {pricing_class:pricingClass,version:1,max_discount:maximum};
  if(sql.includes('commercial_policies'))return {version:revision,value:{...(configured?policy():{}),classes:{[pricingClass??'NEW']:{strategy,level:referenceLevel}}}};
  if(sql.startsWith('SELECT configuration'))return {configuration:{calculation}};
  if(sql.includes('FROM crm_price_levels'))return {id:2,label:'SAMPLE reference',meaning:{instructions:'SAMPLE approved source'},configuration:{priceListId:10,calculation},status:'CONFIRMED',updated_at:'2026-11-01'};
  if(sql.includes('FROM crm_price_lists'))return {id:10,currency:'INR',effective_from:'2026-01-01',effective_to:'2026-12-31',discount_percent:'5'};
  if(sql.includes('FROM crm_price_list_items'))return {id:20,unit_price:referencePrice,discount_percent:lineDiscount,item_revision:'same',current_item_revision:'same',approved_uom:'NOS',current_uom:'NOS',approved_part_code:'SAMPLE',current_part_code:'SAMPLE'};
  return {};
 }})};
}

test('Customer discount pricing requires explicit ranges, unit and approved reference level',()=>{
 assert.equal(validateCommercial(policy()).classes.NEW.strategy,'CUSTOMER_DISCOUNT');
 for(const patch of [{discounts:undefined},{discounts:{...discounts,unit:'RUPEES'}},{classes:{NEW:{strategy:'CUSTOMER_DISCOUNT'}}}])assert.throws(()=>validateCommercial({...policy(),...patch}));
 const wrong=policy();wrong.classes.RATE_CONTRACT={strategy:'CUSTOMER_DISCOUNT',level:2};assert.throws(()=>validateCommercial(wrong));
});
test('Discount categories reject gaps, overlaps, duplicates and missing coverage',()=>{
 for(const edit of [v=>v.categories[1].minimum='11',v=>v.categories[1].minimum='9',v=>v.categories[0].name=v.categories[1].name,v=>v.categories[0].minimum='1',v=>v.categories[2].maximum='99',v=>v.categories[0].maximum='0']){
  const v=policy();edit(v.discounts);assert.throws(()=>validateCommercial(v));
 }
});
test('Every exact discount boundary has one category; purchase-history tiers are independent',()=>{
 for(const [value,expected] of [['0','favorite'],['9.999999','favorite'],['10','too much favorite'],['19.999999','too much favorite'],['20','too too much favorite'],['100','too too much favorite']])assert.equal(discountCategory(value,discounts),expected);
 assert.equal(discountCategory(null,discounts),null);assert.equal(discountCategory('20',undefined),null);
});
test('Preview uses the approved list rate and customer ceiling with exact decimal precision',async()=>{
 const result=await resolveCustomerPricing(source(),1,'company',{itemId:1,quantity:'1'},'2026-12-10');
 assert.equal(result.unitPrice,'100.123456');assert.equal(result.discountPercent,'0');assert.equal(result.referenceUnitPrice,'100.123456');assert.equal(result.minimumUnitPrice,'80.098765');assert.equal(result.context.customerDiscount.category,'too too much favorite');
 for(const discountPercent of ['0','19.999999','20.000000'])await bindCustomerPricing(source(),1,'company',{itemId:1,quantity:'1',unitPrice:result.unitPrice,discountPercent},'2026-12-10');
});
test('Save/approval revalidation blocks excess discount and changing the reference rate',async()=>{
 const line={itemId:1,quantity:'1',unitPrice:'100.123456',discountPercent:'20.000001'};
 await assert.rejects(()=>bindCustomerPricing(source(),1,'company',line,'2026-12-10'),{code:'CUSTOMER_DISCOUNT_EXCEEDED'});
 await assert.rejects(()=>bindCustomerPricing(source(),1,'company',{...line,unitPrice:'99',discountPercent:'20'},'2026-12-10'),{code:'CUSTOMER_DISCOUNT_BASE_REQUIRED'});
 await assert.rejects(()=>resolveCustomerPricing(source({maximum:null}),1,'company',line,'2026-12-10'),{code:'CUSTOMER_DISCOUNT_NOT_CONFIGURED'});
});
test('A changed customer ceiling or company policy invalidates the saved pricing binding',async()=>{
 const line={itemId:1,quantity:'1',unitPrice:'100.123456',discountPercent:'10'},customerPricing=await bindCustomerPricing(source(),1,'company',line,'2026-12-10');
 for(const db of [source({maximum:'15'}),source({revision:2})])await assert.rejects(()=>bindCustomerPricing(db,1,'company',{...line,customerPricing},'2026-12-10'),{code:'CUSTOMER_PRICING_CHANGED'});
});
test('Customer discount strategy uses the approved gross list price without stacking embedded discounts',async()=>{
 for(const calculation of ['LINE_DISCOUNT','LIST_DISCOUNT','BOTH_DISCOUNTS']){const value=await resolveCustomerPricing(source({calculation}),1,'company',{itemId:1,quantity:'1'},'2026-12-10');assert.equal(value.unitPrice,'100.123456');assert.equal(value.discountPercent,'0');}
});
test('Existing pricing contexts retain their legacy fingerprint shape',async()=>{
 const c=await customerCommercialContext({prepare:()=>({get:async()=>null})},1,'company');
 assert.deepEqual(Object.keys(c).sort(),['companyId','controlVersion','policyVersion','pricingClass','strategy']);
});
test('Exclusive approved contracts remain net prices and never receive a second discount',async()=>{
 const result=await resolveCustomerPricing(source({contract:true,maximum:'50'}),1,'company',{itemId:1,quantity:'1'},'2026-12-10');
 assert.equal(result.unitPrice,'60.123456');assert.equal(result.discountPercent,'0');assert.equal(result.source.contractId,'SAMPLE_CONTRACT');
 await assert.rejects(()=>bindCustomerPricing(source({contract:true,maximum:'50'}),1,'company',{itemId:1,quantity:'1',unitPrice:result.unitPrice,discountPercent:'1'},'2026-12-10'),{code:'CUSTOMER_NET_PRICE_REQUIRED'});
});
test('Only Owner/Admin can set a customer ceiling, and ordinary edits preserve it',async()=>{
 let saved;const old={classification:'NEW',pricing_class:'NEW',max_discount:'20',version:1};
 const repository={db:{prepare:()=>({get:async()=>null})},customer:async()=>({id:1}),controls:async()=>old,lockKey:async()=>{},saveControls:async(...args)=>{saved=args;return {...old,max_discount:args[6]};}};
 const service=new OperationsService({repository,transactions:{run:async(a,r,fn)=>fn()},audit:{record:async()=>{}},access:{require(){}}});
 const body={classification:'NEW',pricingClass:'NEW',creditExempt:false,version:1,reason:'SAMPLE pure check'};
 for(const role of ['EXECUTIVE','MANAGER','ACCOUNTS','OPERATIONS_COORDINATOR'])await assert.rejects(()=>service.controls({id:1,role},1,{...body,maxDiscount:'25'}),{status:403});
 await service.controls({id:1,role:'EXECUTIVE'},1,body);assert.equal(saved[6],'20');
 for(const role of ['OWNER','ADMIN']){await service.controls({id:1,role},1,{...body,maxDiscount:'25.000001'});assert.equal(saved[6],'25.000001');}
 await assert.rejects(()=>service.controls({id:1,role:'OWNER'},1,{...body,maxDiscount:'100.000001'}),{status:422});
});
test('Legacy company-policy updates preserve configured discount ranges; other roles cannot change them',async()=>{
 const service=new CustomerManagementService({db:{}});let saved;
 service.permission=()=>{};service.access=async()=>{};service.run=async(a,r,fn)=>fn();service.audit=async()=>{};
 service.repository={policy:async()=>({version:1,value:policy()}),one:async(sql,...args)=>{if(sql.startsWith('INSERT')){saved=JSON.parse(args[1]);return {version:2,value:saved};}return {id:'company'};}};
 await service.savePolicy({id:1,role:'MANAGER'},1,'company',{version:1,value:{classes:policy().classes},reason:'SAMPLE legacy edit'});assert.deepEqual(saved.discounts,discounts);
 const changed=policy();changed.discounts.categories[0].maximum='9';changed.discounts.categories[1].minimum='9';
 await assert.rejects(()=>service.savePolicy({id:1,role:'MANAGER'},1,'company',{version:1,value:changed,reason:'SAMPLE forbidden'}),{status:403});
});

for(const pricingClass of ['NEW','MEDIUM_DISCOUNT','DEALER_NETWORK','RATE_CONTRACT']){
 test(pricingClass+' requires its own explicit ceiling once company discounts are configured',async()=>{
  const options={pricingClass,strategy:pricingClass==='RATE_CONTRACT'?'RATE_CONTRACT':'CUSTOMER_DISCOUNT',contract:pricingClass==='RATE_CONTRACT'};
  await assert.rejects(resolveCustomerPricing(source({...options,maximum:null}),1,'company',{itemId:1,quantity:'1'},'2026-12-10'),{code:'CUSTOMER_DISCOUNT_NOT_CONFIGURED'});
  const value=await resolveCustomerPricing(source({...options,maximum:'50'}),1,'company',{itemId:1,quantity:'1'},'2026-12-10');
  assert.equal(value.discountPercent,'0','A ceiling must never be automatically granted.');assert.ok(value.referenceUnitPrice);
  await bindCustomerPricing(source({...options,maximum:'50'}),1,'company',{itemId:1,quantity:'1',unitPrice:value.unitPrice,discountPercent:'0'},'2026-12-10');
 });
}

test('An unclassified customer cannot bypass configured company discount rules',async()=>{
 await assert.rejects(resolveCustomerPricing(source({pricingClass:null}),1,'company',{itemId:1,quantity:'1'},'2026-12-10'),{code:'CUSTOMER_DISCOUNT_BASE_REQUIRED'});
 const legacy=await resolveCustomerPricing(source({pricingClass:null,maximum:null,configured:false}),1,'company',{itemId:1,quantity:'1'},'2026-12-10');assert.equal(legacy.state,'UNCLASSIFIED');
});

test('A configured customer ceiling cannot be ignored when the company policy or reference level is missing',async()=>{
 for(const options of [{configured:false},{referenceLevel:null}]){
  await assert.rejects(resolveCustomerPricing(source(options),1,'company',{itemId:1,quantity:'1'},'2026-12-10'),e=>['CUSTOMER_DISCOUNT_NOT_CONFIGURED','CUSTOMER_DISCOUNT_BASE_REQUIRED'].includes(e.code));
 }
 const settings=policy();delete settings.discounts.basis;assert.throws(()=>validateCommercial(settings));
});

test('Built-in price-level discounts count toward the ceiling even when the line discount is zero',async()=>{
 const line={itemId:1,quantity:'1'};
 await assert.rejects(resolveCustomerPricing(source({strategy:'PRICE_LEVEL',calculation:'BOTH_DISCOUNTS',maximum:'10'}),1,'company',line,'2026-12-10'),{code:'CUSTOMER_DISCOUNT_EXCEEDED'});
 const current=await resolveCustomerPricing(source({strategy:'PRICE_LEVEL',calculation:'BOTH_DISCOUNTS',maximum:'15'}),1,'company',line,'2026-12-10');assert.equal(current.unitPrice,'85.605555');
});

test('A fixed exclusive contract above the cap is held, not silently discounted or exempted',async()=>{
 await assert.rejects(resolveCustomerPricing(source({contract:true,maximum:'20'}),1,'company',{itemId:1,quantity:'1'},'2026-12-10'),{code:'CUSTOMER_DISCOUNT_EXCEEDED'});
});

test('Manual-review prices enforce the total effective discount, not only the visible percent',async()=>{
 const db=source({strategy:'MANUAL_REVIEW'}),line={itemId:1,quantity:'1',unitPrice:'85',discountPercent:'0'};
 assert.equal((await bindCustomerPricing(db,1,'company',line,'2026-12-10')).state,'MANUAL_REVIEW');
 await assert.rejects(bindCustomerPricing(db,1,'company',{...line,discountPercent:'10'},'2026-12-10'),{code:'CUSTOMER_DISCOUNT_EXCEEDED'});
 // The requirement is a discount ceiling, not an upper selling-price ceiling.
 await bindCustomerPricing(db,1,'company',{...line,unitPrice:'110'},'2026-12-10');
});

test('Zero and hundred-percent ceilings retain exact boundary behavior without inventing margins',async()=>{
 const line={itemId:1,quantity:'1',unitPrice:'100.123456',discountPercent:'0'};
 await bindCustomerPricing(source({maximum:'0'}),1,'company',line,'2026-12-10');
 await assert.rejects(bindCustomerPricing(source({maximum:'0'}),1,'company',{...line,discountPercent:'0.000001'},'2026-12-10'),{code:'CUSTOMER_DISCOUNT_EXCEEDED'});
 await bindCustomerPricing(source({maximum:'100'}),1,'company',{...line,discountPercent:'100'},'2026-12-10');
 await assert.rejects(resolveCustomerPricing(source({referencePrice:'0'}),1,'company',line,'2026-12-10'),{code:'CUSTOMER_DISCOUNT_BASE_REQUIRED'});
});

test('Malformed prices and percentages are rejected as validation errors before arithmetic',async()=>{
 for(const patch of [{unitPrice:'NaN'},{unitPrice:'1e2'},{unitPrice:'-1'},{discountPercent:'20.0000001'},{discountPercent:'101'}])await assert.rejects(bindCustomerPricing(source(),1,'company',{itemId:1,quantity:'1',unitPrice:'100.123456',discountPercent:'0',...patch},'2026-12-10'),{status:422});
});

test('Legacy quotation send rechecks enforce newly configured ceilings without breaking unconfigured legacy pricing',async()=>{
 const line={itemId:1,quantity:'1',unitPrice:'100.123456',discountPercent:'21'};
 await assert.rejects(bindCustomerPricing(source(),1,'company',line,'2026-12-10',{discountOnly:true}),{code:'CUSTOMER_DISCOUNT_EXCEEDED'});
 assert.equal(await bindCustomerPricing(source({maximum:null,configured:false,strategy:'PRICE_LEVEL'}),1,'company',line,'2026-12-10',{discountOnly:true}),null);
});

test('Changing only the approved reference price invalidates a manual price binding',async()=>{
 const line={itemId:1,quantity:'1',unitPrice:'95',discountPercent:'0'},customerPricing=await bindCustomerPricing(source({strategy:'MANUAL_REVIEW'}),1,'company',line,'2026-12-10');
 await assert.rejects(bindCustomerPricing(source({strategy:'MANUAL_REVIEW',referencePrice:'101'}),1,'company',{...line,customerPricing},'2026-12-10'),{code:'CUSTOMER_PRICING_CHANGED'});
});

test('A changed gross reference invalidates the binding even when its discounted net rate stays identical',async()=>{
 const old=source({strategy:'PRICE_LEVEL',calculation:'LINE_DISCOUNT',referencePrice:'100',lineDiscount:'10'}),next=source({strategy:'PRICE_LEVEL',calculation:'LINE_DISCOUNT',referencePrice:'90',lineDiscount:'0'}),line={itemId:1,quantity:'1',unitPrice:'90',discountPercent:'0'};
 const customerPricing=await bindCustomerPricing(old,1,'company',line,'2026-12-10');
 await assert.rejects(bindCustomerPricing(next,1,'company',{...line,customerPricing},'2026-12-10'),{code:'CUSTOMER_PRICING_CHANGED'});
});

test('Corrupt or incomplete category policies fail closed instead of producing a server error',()=>{
 for(const input of [{}, {...discounts,categories:null}, {...discounts,basis:undefined}, {...discounts,categories:[{name:'favorite',minimum:'bad',maximum:'100'}]}])assert.equal(discountCategory('20',input),null);
 assert.equal(discountCategory('NaN',discounts),null);
});

test('Legacy mutation gates refuse configured ceilings, including zero, and unresolved company discount rules',async()=>{
 for(const row of [{maximum:'0',configured:false},{maximum:'20',configured:false},{maximum:null,configured:true}])await assert.rejects(requireLegacyDiscountReview({prepare:sql=>({get:async()=>sql.includes('FROM customers')?row:{}})},1),{code:'CUSTOMER_DISCOUNT_WORKFLOW_REQUIRED'});
 await requireLegacyDiscountReview({prepare:()=>({get:async()=>({maximum:null,configured:false})})},1);
});

test('Non-admin company-policy edits cannot change an existing discount reference through another pricing strategy',async()=>{
 const service=new CustomerManagementService({db:{}}),old=policy();old.classes.NEW={strategy:'PRICE_LEVEL',level:2};
 service.permission=()=>{};service.access=async()=>{};service.run=async(a,r,fn)=>fn();service.audit=async()=>{};
 service.repository={policy:async()=>({version:1,value:old}),one:async()=>({id:'company'})};
 const value=structuredClone(old);value.classes.NEW.level=3;
 await assert.rejects(service.savePolicy({id:1,role:'MANAGER'},1,'company',{version:1,value,reason:'SAMPLE forbidden reference change'}),{status:403});
});

test('Legacy classification-only policy updates preserve all configured classes and discount ranges',async()=>{
 const service=new CustomerManagementService({db:{}});let saved;
 service.permission=()=>{};service.access=async()=>{};service.run=async(a,r,fn)=>fn();service.audit=async()=>{};
 service.repository={policy:async()=>({version:1,value:policy()}),one:async(sql,...args)=>{if(sql.startsWith('INSERT')){saved=JSON.parse(args[1]);return {version:2,value:saved};}return {id:'company'};}};
 await service.savePolicy({id:1,role:'MANAGER'},1,'company',{version:1,value:{classification:{basis:'COMPLETED_ORDER',statuses:['DELIVERED'],periodDays:null,existingMinimum:1,potentialBelow:null}},reason:'SAMPLE independent history rule'});
 assert.deepEqual(saved.classes,policy().classes);assert.deepEqual(saved.discounts,discounts);
});

test('Owner/Admin must select a confirmed price level before a new discount policy is persisted',async()=>{
 for(const role of ['OWNER','ADMIN'])for(const ready of [false,true]){
  let written=false;
  const service=new CustomerManagementService({db:{prepare:sql=>({get:async()=>sql.includes('FROM crm_price_levels')?(ready?{status:'CONFIRMED',is_deleted:false}:null):{}})}});
  service.permission=()=>{};service.access=async()=>{};service.run=async(a,r,fn)=>fn();service.audit=async()=>{};
  service.repository={policy:async()=>({version:0,value:{}}),one:async sql=>{if(sql.startsWith('INSERT')){written=true;return {version:1};}return {id:'company'};}};
  const result=service.savePolicy({id:1,role},1,'company',{version:0,value:policy(),reason:'SAMPLE explicit reference review'});
  if(ready)assert.equal((await result).version,1);else await assert.rejects(result,{status:422});
  assert.equal(written,ready);
 }
});
