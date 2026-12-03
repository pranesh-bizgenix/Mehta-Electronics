export type QuotationNumericField='quantity'|'unitPrice'|'discountPercent'|'taxPercent';
export function quotationNumberError(value:unknown,field:QuotationNumericField):string|null;
