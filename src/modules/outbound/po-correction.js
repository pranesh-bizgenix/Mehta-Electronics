import {compareCustomerPo} from '../../customer-po-comparison.js';
import {conflict} from '../../core/errors.js';
import {fingerprint} from '../../core/runtime.js';

const labels={quantity:'Quantity',unitPrice:'Unit price',discountPercent:'Discount %',taxPercent:'GST %',netUnitPrice:'Net unit price'};
const text=value=>String(value??'').replace(/[\u0000-\u001f]+/g,' ').trim();

/** A correction request quotes saved public facts only; it never accepts a PO,
 * changes an agreed price or exposes private costs. The exact template is
 * checked again before approval/sending through the existing draft pipeline. */
export function customerPoCorrection(order,quote){
 const comparison=compareCustomerPo(order,quote);
 if(!comparison.linked||!comparison.flags.length)throw conflict('The linked customer PO has no quotation differences requiring correction.','PO_CORRECTION_NOT_REQUIRED');
 const lines=[];
 for(const row of comparison.comparisons.filter(row=>row.issues.length)){
  lines.push(`Item ${text(row.partCode)||'(item reference missing)'}`);
  if(!row.po)lines.push('- This quoted item is missing from the customer PO. Please review it.');
  else if(!row.quote)lines.push('- The quotation match is missing or ambiguous. Please confirm the correct item reference.');
  else{
   for(const d of row.differences)lines.push(`- ${labels[d.field]||text(d.field)}: customer PO ${text(d.po)}; quotation ${text(d.quote)}.`);
   if(row.po.uom!==row.quote.uom)lines.push(`- Unit of measurement: customer PO ${text(row.po.uom)}; quotation ${text(row.quote.uom)}.`);
  }
 }
 if(comparison.flags.includes('TAX_JURISDICTION_DIFFERENCE'))lines.push(`Tax jurisdiction: customer PO seller/place-of-supply ${text(order.sellerState)}/${text(order.placeOfSupply)}; quotation ${text(quote.sellerState)}/${text(quote.placeOfSupply)}.`);
 const body=['Dear Customer,','',`While reviewing your PO ${text(order.poNumber)||text(order.order_number)}, we found differences from quotation ${text(comparison.quoteNumber)||'(reference unavailable)'}${comparison.quoteVersion?`, version ${comparison.quoteVersion}`:''}.`,'','Please review the following saved details and send a corrected PO:',...lines,'',`Customer PO total: ${text(comparison.poTotal)}. Quotation total: ${text(comparison.quoteTotal)}.`,'','This is a request to correct the PO before further review; it does not confirm acceptance of the order.','','Regards','Mehta Electric Corporation — Sales'].join('\n');
 if(body.length>50000)throw conflict('The comparison is too long for one email. Review the PO before preparing a correction request.');
 return {body,comparison,fingerprint:fingerprint({order,quote})};
}
