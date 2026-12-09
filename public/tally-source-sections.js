// Presentation only: callers supply fields already filtered by the API's role boundary.
// No source values are copied into CRM commercial settings or stock balances.
const groups=[
 ['contact','Contact and addresses',/(?:ADDRESS|MAILINGNAME|CONTACT|MOBILE|PHONE|EMAIL|WEBSITE|PINCODE|COUNTRY|STATENAME)/i],
 ['registration','Registration and tax',/(?:GST|HSN|INCOMETAX|PAN|MSME|TAXABILITY|TAXCLASS)/i],
 ['pricing','Source price lists and credit terms',/(?:PRICE|DISCOUNT|CREDIT|BILLCREDIT|MRP)/i],
 ['locations','Batch and godown allocations',/(?:BATCHALLOCATIONS|BATCHNAME|GODOWN|MFDON|EXPIRY)/i],
 ['units','Units and conversion',/(?:BASEUNIT|ADDITIONALUNIT|CONVERSION|DENOMINATOR|DECIMALPLACES|ISSIMPLEUNIT)/i],
 ['balances','Source balances and values',/(?:BALANCE|CLOSINGRATE|OPENINGRATE|CLOSINGVALUE|OPENINGVALUE)/i],
 ['bank','Bank details',/(?:BANK|IFS|MICR|SWIFT|ACCOUNTHOLDER)/i],
 ['custom','Custom Tally fields',/(?:^|\/)UDF[:/]/i]
];
const labels={NAME:'Name',DATE:'Date',APPLICABLEFROM:'Applies from',PRICELEVEL:'Price level',RATE:'Rate',DISCOUNT:'Discount',
 GSTIN:'GSTIN',PARTYGSTIN:'Party GSTIN',GSTREGISTRATIONTYPE:'GST registration type',HSNCODE:'HSN code',GSTRATE:'GST rate',GSTRATEDUTYHEAD:'Tax component',
 ADDRESS:'Address',BASICBUYERADDRESS:'Buyer address',CONSIGNEEADDRESS:'Consignee address',PINCODE:'PIN code',STATENAME:'State',COUNTRYNAME:'Country',
 EMAIL:'Email',EMAILID:'Email',LEDGERPHONE:'Phone',LEDGERMOBILE:'Mobile',LEDGERCONTACT:'Contact person',
 BASEUNITS:'Base unit',ADDITIONALUNITS:'Additional unit',CONVERSION:'Conversion',DENOMINATOR:'Conversion denominator',DECIMALPLACES:'Decimal places',
 OPENINGBALANCE:'Opening balance / quantity',CLOSINGBALANCE:'Closing balance / quantity',OPENINGRATE:'Opening rate',CLOSINGRATE:'Closing rate',OPENINGVALUE:'Opening value',CLOSINGVALUE:'Closing value',
 CREDITLIMIT:'Credit limit',BILLCREDITPERIOD:'Credit period',BANKACCOUNTNUMBER:'Account number',IFSCODE:'IFSC',BANKACCHOLDERNAME:'Account holder',
 GODOWNNAME:'Godown',BATCHNAME:'Batch',MFDON:'Manufactured on',EXPIRYPERIOD:'Expiry date / period (source)',
 FULLPRICELIST:'Price list',PRICELEVELLIST:'Price tier',BATCHALLOCATIONS:'Batch allocation',GSTDETAILS:'GST details',STATEWISEDETAILS:'State detail',RATEDETAILS:'Tax rate detail',
 HSNDETAILS:'HSN details',CONTACTDETAILS:'Contact',STANDARDPRICELIST:'Standard price',STANDARDCOSTLIST:'Standard cost'};
export function tallySourceFieldLabel(key){
 return key.split('/').filter(part=>part&&part!=='xml'&&part!=='#text').map(part=>/^\d+$/.test(part)?String(Number(part)+1):labels[part.replace(/\.LIST$/,'')]||part.replace(/\.LIST$/,'').replaceAll('_',' ').toLowerCase()).join(' / ');
}
export function tallySourceSections(fields){
 const sections=new Map(groups.map(([id,title])=>[id,{id,title,fields:[]}]));
 for(const [key,value]of Object.entries(fields)){
  if(!key.startsWith('/xml/')||value==null||typeof value==='object'||String(value).trim()===''||/^(?:not applicable|not supplied|not delivered)$/i.test(String(value).trim()))continue;
  // Keep source attributes/empty-list markers in the existing original-fields view.
  if(/\/@/.test(key))continue;
  // Configuration/status flags remain in Original fields, not the business profile.
  const leaf=key.split('/').filter(part=>part!=='#text').at(-1);
  if(/^(?:IS|IGNORE|USE|OVERRIDE|CAN|HAS|ALLOW|VCHGSTSTATUS|VCHSTATUS)/.test(leaf||''))continue;
  const group=groups.find(([, ,pattern])=>pattern.test(key));
  if(group)sections.get(group[0]).fields.push({key,value});
 }
 return [...sections.values()].filter(section=>section.fields.length);
}
