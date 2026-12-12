import {test} from 'node:test';
import assert from 'node:assert/strict';
import {customerPricePatch} from '../apps/web/features/customers/management-api.ts';

const preview=strategy=>({state:'RESOLVED',context:{pricingClass:'NEW',policyVersion:1,strategy:{strategy},customerDiscount:{maximum:'20',unit:'PERCENT',basis:'APPROVED_LIST_PRICE',category:'too too much favorite'}},unitPrice:'100.123456',discountPercent:'0',source:{level:2,fingerprint:'source'},fingerprint:'binding'});
test('Applying a customer-discount preview never grants the maximum or retains a stale net-price binding',()=>{
 const patch=customerPricePatch(preview('CUSTOMER_DISCOUNT'));assert.equal(patch.unitPrice,'100.123456');assert.equal(patch.discountPercent,'0');assert.equal(patch.pricingSelection,undefined);assert.equal(patch.customerPricing.fingerprint,'binding');
});
test('Net price levels retain their exact level binding even when customer ceiling metadata is present',()=>{
 assert.deepEqual(customerPricePatch(preview('PRICE_LEVEL')).pricingSelection,{level:2,fingerprint:'source'});
});
test('Manual review clears the previous net-price selection while preserving staff-entered price fields',()=>{
 const patch=customerPricePatch({...preview('MANUAL_REVIEW'),state:'MANUAL_REVIEW'});assert.equal(patch.pricingSelection,undefined);assert.equal(patch.customerPricing.state,'MANUAL_REVIEW');assert.equal(Object.hasOwn(patch,'unitPrice'),false);assert.equal(Object.hasOwn(patch,'discountPercent'),false);
});
test('An exclusive contract never inherits a level selection from a previous customer',()=>{
 const patch=customerPricePatch({...preview('RATE_CONTRACT'),source:{contractId:'contract'}});assert.equal(patch.pricingSelection,undefined);assert.equal(patch.discountPercent,'0');
});
test('Unclassified legacy customers clear both bindings instead of keeping another customer authority',()=>{
 const patch=customerPricePatch({...preview('PRICE_LEVEL'),state:'UNCLASSIFIED'});assert.equal(patch.customerPricing,undefined);assert.equal(patch.pricingSelection,undefined);
});
