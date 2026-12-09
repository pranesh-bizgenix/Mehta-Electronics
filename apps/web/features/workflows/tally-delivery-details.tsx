'use client';
import {DataTable} from '@/components/ds';

type Fields=Record<string,unknown>;
const object=(value:unknown):Fields=>value&&typeof value==='object'&&!Array.isArray(value)?value as Fields:{};
const text=(value:unknown)=>typeof value==='string'||typeof value==='number'?String(value):'Not supplied';
const address=(value:unknown)=>Array.isArray(value)?value.filter(line=>typeof line==='string'&&line.trim()).join(', ')||'Not supplied':'Not supplied';
const date=(value:unknown)=>typeof value==='string'&&/^\d{8}$/.test(value)?`${value.slice(6)}/${value.slice(4,6)}/${value.slice(0,4)}`:text(value);

/** One operational presentation for orders, quotations, invoices and source movements. */
export function TallyDeliveryDetails({context,lines=[]}:{context:unknown;lines?:unknown[]}){
 const source=object(context),shipping=object(source.shipping);
 const allocations=lines.flatMap((line,index)=>{
  const row=object(line);
  return (Array.isArray(row.allocations)?row.allocations:[]).map((value,batch)=>({...object(value),id:`${index}:${batch}`,item:row.stockItemName??row.item,line:Number(row.position)||index+1}));
 });
 return <section className="stack" aria-label="Delivered addresses and allocations"><h3>Buyer, delivery and shipment references</h3>
  <dl className="ds-facts">{[
   ['Buyer',text(source.buyerName)],['Billing address',address(source.billingAddress)],['Buyer GSTIN',text(source.buyerGstin)],
   ['Consignee',text(source.consigneeName)],['Delivery address',address(source.deliveryAddress)],['Consignee GSTIN',text(source.consigneeGstin)],['Place of supply',text(source.placeOfSupply)]
  ].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
  {Object.values(shipping).some(Boolean)&&<dl className="ds-facts">{Object.entries({shippedBy:'Shipped by',documentNumber:'Shipping document',documentDate:'Shipping document date',vehicle:'Vehicle / vessel',destination:'Destination',deliveryNoteNumber:'Delivery note',deliveryNoteDate:'Delivery note date'}).map(([key,label])=><div key={key}><dt>{label}</dt><dd>{key.endsWith('Date')?date(shipping[key]):text(shipping[key])}</dd></div>)}</dl>}
  {(source.paymentTerms||source.creditPeriod||Array.isArray(source.deliveryTerms)&&source.deliveryTerms.length>0)&&<dl className="ds-facts">{[['Payment terms',text(source.paymentTerms)],['Credit / payment period (source)',text(source.creditPeriod)],['Delivery terms',address(source.deliveryTerms)]].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
  {allocations.length>0&&<><h3>Line delivery, batch and godown allocations</h3><p>Original source references and quantities. Pending quantities are not calculated from actual minus billed; expiry periods are not converted into dates. These rows do not reserve stock or prove delivery.</p>
   <DataTable<Fields&{id:string}> id="tally-delivery-allocations" caption="Source order and batch allocations" rows={allocations} rowKey={row=>row.id} columns={Object.entries({line:'Line',item:'Item',orderNumber:'Order reference',orderDueDate:'Order due date',godown:'Godown',destinationGodown:'Destination godown',batch:'Batch',actualQuantity:'Actual quantity',billedQuantity:'Billed quantity',pendingQuantity:'Pending quantity (source)',trackingNumber:'Tracking reference',manufacturedOn:'Manufactured on',expiryPeriod:'Expiry date / period (source)'}).map(([key,label])=>({key,header:label,render:row=>key==='orderDueDate'||key==='manufacturedOn'?date(row[key]):text(row[key])}))}/>
  </>}
 </section>;
}
