import {decimal,compare} from './money.js';

/** Validate the original input. Never remove signs, exponent letters or separators
 * and accidentally turn an invalid entry into a different commercial value. */
export function quotationNumberError(value,field){
 const label={quantity:'Quantity',unitPrice:'Unit rate',discountPercent:'Discount',taxPercent:'GST'}[field];
 if(!label)throw new TypeError('Unknown quotation numeric field.');
 if(typeof value!=='string'||!/^\d{1,12}(?:\.\d{1,6})?$/.test(value))return `${label}: enter a non-negative plain decimal, with up to 12 digits and 6 decimal places.`;
 const number=decimal(value);
 if(field==='quantity'&&compare(number,decimal('0'))<=0)return 'Quantity must be greater than zero.';
 if(['discountPercent','taxPercent'].includes(field)&&compare(number,decimal('100'))>0)return `${label} must be between 0 and 100%.`;
 return null;
}
