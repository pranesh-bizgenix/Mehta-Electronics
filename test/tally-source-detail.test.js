import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mapTallySalesDocument,tallyDeliveryContext,tallyOrderAllocations} from '../src/tally-sales-documents.js';
import {financialVoucher} from '../src/tally-financial-read.js';
import {tallySourceSections,tallySourceFieldLabel} from '../public/tally-source-sections.js';
import {TallyFinancialReadService} from '../src/tally-financial-read.js';

test('delivered addresses stay distinct and operational context excludes commercial values',()=>{
 const raw={BASICBUYERNAME:{'#text':'Buyer & Co'},'BASICBUYERADDRESS.LIST':{BASICBUYERADDRESS:[{'#text':'Billing one'},{'#text':'Billing two'}]},
  CONSIGNEENAME:'Site team','CONSIGNEEADDRESS.LIST':{CONSIGNEEADDRESS:['Site one','Site two']},PARTYGSTIN:'source-buyer-gstin',CONSIGNEEGSTIN:'source-site-gstin',
  BASICSHIPDOCUMENTNO:'000045',BASICSHIPVESSELNO:'Vehicle 01',AMOUNT:'9007199254740993.1234',CREDITLIMIT:'5000',BANKACCOUNTNUMBER:'private-account'};
 const before=structuredClone(raw),context=tallyDeliveryContext(raw);
 assert.deepEqual(context.billingAddress,['Billing one','Billing two']);assert.deepEqual(context.deliveryAddress,['Site one','Site two']);
 assert.equal(context.shipping.documentNumber,'000045');assert.equal(context.buyerName,'Buyer & Co');
 assert.ok(!JSON.stringify(context).includes('9007199254740993'));assert.ok(!JSON.stringify(context).includes('private-account'));assert.deepEqual(raw,before);
 const missing=tallyDeliveryContext({ADDRESS:{'#text':'Unclassified address'}});assert.deepEqual(missing.billingAddress,[]);assert.deepEqual(missing.deliveryAddress,[]);
});

test('order allocations preserve multiple schedules and never invent pending stock or expiry dates',()=>{
 const raw={VOUCHERTYPENAME:'Purchase Order','ALLINVENTORYENTRIES.LIST':{STOCKITEMNAME:'Item A',ACTUALQTY:'10 Nos',BILLEDQTY:'3 Nos',
  'BATCHALLOCATIONS.LIST':[{ORDERNO:'PO-001',ORDERDUEDATE:'20261210',ACTUALQTY:'4 Nos',GODOWNNAME:'Store A',EXPIRYPERIOD:'12 Months'},
   {ORDERNO:'PO-001',ORDERDUEDATE:'20261220',ACTUALQTY:'6 Nos',GODOWNNAME:'Store B',PENDINGQTY:'0 Nos'}]}};
 const line=mapTallySalesDocument(raw).lines[0];assert.equal(line.pendingQuantity,null);assert.equal(line.allocations.length,2);
 assert.equal(line.allocations[0].expiryPeriod,'12 Months');assert.equal(line.allocations[0].pendingQuantity,null);assert.equal(line.allocations[1].pendingQuantity,'0 Nos');
 assert.equal(line.allocations[0].orderDueDate,'20261210');assert.deepEqual(tallyOrderAllocations({}),[]);
});

test('financial allocations preserve exact source decimals and source credit periods without summing duplicates',()=>{
 const amount='-9007199254740993.123456';
 const allocation={NAME:'Project one',AMOUNT:amount};
 const raw={'ALLLEDGERENTRIES.LIST':{LEDGERNAME:'Sales','BILLALLOCATIONS.LIST':{NAME:'INV-001',AMOUNT:amount,BILLDUEDATE:'30 Days',BILLCREDITPERIOD:'30 Days'},
  'CATEGORYALLOCATIONS.LIST':{CATEGORY:'Department','COSTCENTREALLOCATIONS.LIST':allocation},'COSTCENTREALLOCATIONS.LIST':allocation},
  'ALLINVENTORYENTRIES.LIST':{'ACCOUNTINGALLOCATIONS.LIST':{LEDGERNAME:'Purchase','CATEGORYALLOCATIONS.LIST':{CATEGORY:'Job','COSTCENTREALLOCATIONS.LIST':{NAME:'Site one',AMOUNT:'0.000001'}}}}};
 const parsed=financialVoucher(raw);assert.equal(parsed.bills[0].sourceDueDate,'30 Days');assert.equal(parsed.bills[0].creditPeriod,'30 Days');
 assert.equal(parsed.costCentres.length,3);assert.equal(parsed.costCentres[0].amount,amount);assert.equal(parsed.costCentres[1].amount,amount);
 assert.equal(parsed.costCentres[2].amount,'0.000001');assert.equal(parsed.costCentres[2].source,'item:1/accounting:1');
 assert.equal(parsed.document.document_total,null);assert.deepEqual(financialVoucher({}).costCentres,[]);
});

test('master presentation preserves permitted nested fields, zeroes and source paths without fabricating missing fields',()=>{
 const fields={'/xml/FULLPRICELIST.LIST/0/DATE/#text':'20260401','/xml/FULLPRICELIST.LIST/0/PRICELEVELLIST.LIST/RATE/#text':'00012.3456/Nos',
  '/xml/BATCHALLOCATIONS.LIST/OPENINGBALANCE/#text':'0 Nos','/xml/CONVERSION/#text':'1.000000','/xml/EMAIL/#text':'',
  '/xml/UDF:CUSTOM.LIST/UDF:CUSTOM/#text':'<not HTML>','/meta/session_id':'private-scope','/xml/BATCHALLOCATIONS.LIST/@_TYPE':'Collection'};
 const source=structuredClone(fields),sections=tallySourceSections(fields),rows=sections.flatMap(section=>section.fields);
 assert.equal(sections.find(s=>s.id==='pricing').fields.length,2);assert.equal(sections.find(s=>s.id==='locations').fields[0].value,'0 Nos');
 assert.equal(sections.find(s=>s.id==='custom').fields[0].value,'<not HTML>');assert.equal(rows.length,5);assert.deepEqual(fields,source);
 assert.ok(rows.every(row=>row.key.startsWith('/xml/')&&!row.key.includes('@_TYPE')));assert.deepEqual(tallySourceSections({}),[]);
 assert.equal(tallySourceFieldLabel('/xml/FULLPRICELIST.LIST/0/PRICELEVELLIST.LIST/RATE/#text'),'Price list / 1 / Price tier / Rate');
 assert.deepEqual(tallySourceSections({'/xml/ISGSTAPPLICABLE/#text':'No'}),[]);
});

test('financial detail access fails before any query for nonfinancial roles',async()=>{
 const service=new TallyFinancialReadService({prepare(){throw Error('Unauthorized query executed');}}),url=new URL('https://crm.invalid/?companyId=not-used');
 for(const role of ['MANAGER','EXECUTIVE','LOGISTICS_LEAD','STORE_STAFF','OPERATIONS_COORDINATOR','CUSTOMER_SUPPORT'])await assert.rejects(service.voucher(url,'source-key',{role}),{status:403});
});
