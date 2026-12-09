import {test} from 'node:test';
import assert from 'node:assert/strict';
import {collectionBatches,collectionBatchesAsync,parseCollection,parseStructuredVouchers,isStructuredVoucher,prepareMasterRecords} from '../src/tally-import.js';
import {replayVisibilityPayload,isTallyVoucherCount} from '../src/tally-visibility-replay.js';
import {collectionMetadata} from '../src/tally-collection-metadata.js';

const envelope=rows=>`<ENVELOPE><BODY><DATA><COLLECTION>${rows}</COLLECTION></DATA></BODY></ENVELOPE>`;
const item=(name,inner='')=>`<STOCKITEM NAME="${name}">${inner}</STOCKITEM>`;

test('voucher-type source metadata uses the existing dataset and validates the actual backup window',()=>{
  const row={mode:'SNAPSHOT',from:'2026-04-01',to:'2027-03-03',capturedAt:'2026-12-08T05:30:00Z',sourceTimestamp:null};
  assert.deepEqual(collectionMetadata({voucherTypesXml:row}),{voucherTypesXml:row});
  assert.throws(()=>collectionMetadata({voucherTypesXml:{...row,from:'2027-04-01'}}));
});

test('batched master decoding preserves attributes, custom lists, Unicode, CDATA and exact decimals',()=>{
  const xml=envelope(item('A &amp; B','<BASEUNITS TYPE="String">Nos</BASEUNITS><CLOSINGVALUE>-9007199254740993.12</CLOSINGVALUE><CUSTOM.LIST><VALUE><![CDATA[<STOCKITEM>literal</STOCKITEM>]]></VALUE><NAME>मोटर</NAME></CUSTOM.LIST>')+item('Second','<HSN>00123</HSN>')+'<STOCKITEM NAME="Empty"/>');
  assert.deepEqual([...collectionBatches(xml,'STOCKITEM',1)].flat(),parseCollection(xml,'STOCKITEM'));
});

test('empty and unrelated collections retain the existing empty-result behavior',()=>{
  for(const xml of ['<ENVELOPE/>',envelope(''),envelope('<LEDGER NAME="other"/>')])assert.deepEqual([...collectionBatches(xml,'STOCKITEM')],[]);
});

test('control references crossing scan chunks and Unicode offsets preserve the original parsed fields',()=>{
  const prefix='<ENVELOPE><BODY><DATA><COLLECTION><STOCKITEM NAME="First 🐘"><CUSTOM>';
  const xml=prefix+'x'.repeat(65534-prefix.length)+'&#4;tail</CUSTOM></STOCKITEM>'+item('Next &gt; Item','<CUSTOM>keep &amp; decode</CUSTOM>')+'</COLLECTION></DATA></BODY></ENVELOPE>';
  assert.deepEqual([...collectionBatches(xml,'STOCKITEM',1)].flat(),parseCollection(xml,'STOCKITEM'));
});

test('malformed, error and DTD payloads are rejected before the first batch',()=>{
  for(const xml of ['<ENVELOPE><BODY>', '<OTHER/>','<ENVELOPE><LINEERROR>source error</LINEERROR></ENVELOPE>','<!DOCTYPE ENVELOPE [<!ENTITY x "value">]>'+envelope(item('bad','<NAME>&x;</NAME>'))])assert.throws(()=>collectionBatches(xml,'STOCKITEM').next());
  assert.throws(()=>[...collectionBatches(envelope(''),'UNSUPPORTED')]);
  assert.throws(()=>[...collectionBatches(envelope(''),'STOCKITEM',0)]);
  assert.throws(()=>collectionBatches(envelope(Array.from({length:101},()=>item('valid')).join('')).replace('</ENVELOPE>','<BROKEN></ENVELOPE>'),'STOCKITEM').next());
});

test('batch boundaries preserve duplicate source IDs, global quarantine offsets and normalized-name warnings',()=>{
  const xml=envelope(item('AB-1','<CLOSINGVALUE>1.25</CLOSINGVALUE>')+item('AB1','<CLOSINGVALUE>2.50</CLOSINGVALUE>')+item('AB-1','<CLOSINGVALUE>3.75</CLOSINGVALUE>')+item('Bad','<CLOSINGVALUE>not-money</CLOSINGVALUE>'));
  const expected=prepareMasterRecords(parseCollection(xml,'STOCKITEM'),'items','company','session');
  const seen=new Map(),normalized=new Map(),good=[],bad=[],warnings=[];let offset=0;
  for(const rows of collectionBatches(xml,'STOCKITEM',2)){
    const result=prepareMasterRecords(rows,'items','company','session',{seen,normalized,offset,matchingWarnings:false});
    offset+=rows.length;good.push(...result.good);bad.push(...result.bad);warnings.push(...result.warnings);
  }
  warnings.push(...prepareMasterRecords([],'items','company','session',{seen,normalized}).warnings);
  assert.deepEqual({good,bad,warnings},expected);
  assert.equal(bad[0].index,3);
});

test('15,200 masters are decoded without dropping records at batch boundaries',()=>{
  const size=15200,xml=envelope(Array.from({length:size},(_,i)=>item('PART-'+i,`<BASEUNITS>Nos</BASEUNITS><DETAILS.LIST><CODE>${i}</CODE></DETAILS.LIST>`)).join(''));
  let count=0,batches=0;
  for(const rows of collectionBatches(xml,'STOCKITEM')){
    assert.ok(rows.length<=100);batches++;
    for(const row of rows){assert.equal(row['@_NAME'],'PART-'+count);assert.equal(row['DETAILS.LIST'].CODE['#text'],String(count));count++;}
  }
  assert.equal(count,size);assert.equal(batches,152);
});

test('async master decoding yields to other requests during a large validation pass',async()=>{
  const xml=envelope(Array.from({length:15200},(_,i)=>item('P-'+i,'<CUSTOM>'+'x'.repeat(90)+'</CUSTOM>')).join(''));
  let otherRequestRan=false;setImmediate(()=>{otherRequestRan=true;});
  const iterator=collectionBatchesAsync(xml,'STOCKITEM');
  const first=await iterator.next();assert.equal(otherRequestRan,true);assert.equal(first.value.length,100);
  let count=first.value.length;for await(const rows of iterator)count+=rows.length;
  assert.equal(count,15200);
  await assert.rejects(collectionBatchesAsync('<ENVELOPE><BAD></ENVELOPE>','STOCKITEM').next());
});

test('voucher preflight reuses the parsed collection without changing structured-record selection',()=>{
  const xml=envelope('<VOUCHER>1</VOUCHER><VOUCHER><GUID>source-id</GUID><DATE>20261207</DATE></VOUCHER><VOUCHER><ALLLEDGERENTRIES.LIST><LEDGERNAME>Customer</LEDGERNAME></ALLLEDGERENTRIES.LIST></VOUCHER>');
  assert.deepEqual(parseCollection(xml,'VOUCHER').filter(isStructuredVoucher),parseStructuredVouchers(xml));
});

test('native voucher count metadata is not a logistics record; incomplete business vouchers still quarantine',async()=>{
  assert.equal(isTallyVoucherCount({'#text':'0'}),true);
  assert.equal(isTallyVoucherCount({'#text':'12','@_TYPE':'Number'}),true);
  for(const raw of [{},{'#text':'bad'},{'#text':'0',GUID:{'#text':'real'}},{'#text':'0','@_VCHTYPE':'Receipt Note'}])assert.equal(Boolean(isTallyVoucherCount(raw)),false);
  const writes=[];
  const sql=async(strings,...values)=>{writes.push(strings.join('?'));assert.match(strings.join('?'),/INSERT INTO tally_import_quarantine/);return [];};sql.json=x=>x;
  const payload={id:'payload',company_id:'company',session_id:'session',dataset:'logisticsDocumentsXml',received_at:'2026-12-07T12:00:00Z'};
  const empty=await replayVisibilityPayload(sql,{...payload,content:envelope('<VOUCHER TYPE="Number">0</VOUCHER>')});
  assert.equal(empty.quarantined,0);assert.equal(empty.indexed,0);assert.equal(writes.length,0);
  const invalid=await replayVisibilityPayload(sql,{...payload,content:envelope('<VOUCHER><DATE>20261207</DATE><VOUCHERTYPENAME>Receipt Note</VOUCHERTYPENAME></VOUCHER>')});
  assert.equal(invalid.quarantined,1);assert.equal(writes.length,1);
});

test('cash and bank controls remain complete reports without creating duplicate ledger masters',async()=>{
 const xml=envelope('<LEDGER NAME="ZZTEST Bank"><PARENT>Bank Accounts</PARENT><CLOSINGBALANCE>-1234567890123456.78</CLOSINGBALANCE></LEDGER>'),writes=[];
 const sql=async(strings,...values)=>{assert.match(strings.join('?'),/INSERT INTO tally_visibility_records/);const rows=values.find(Array.isArray);writes.push(...rows);return rows.map((_,i)=>({id:String(i)}));};sql.json=x=>x;
 const result=await replayVisibilityPayload(sql,{id:'payload',company_id:'company',session_id:'session',dataset:'cashBankControlXml',content:xml,received_at:'2026-12-08T12:00:00Z'});
 assert.equal(result.indexed,1);assert.equal(result.entityRows,0);assert.equal(writes[0].entity,'reports');assert.equal(writes[0].key,'cashBankControlXml');
 assert.equal(writes[0].raw.ENVELOPE.BODY.DATA.COLLECTION.LEDGER.CLOSINGBALANCE['#text'],'-1234567890123456.78');assert.ok(!writes.some(r=>r.entity==='ledgers'));
});

test('voucher replay bounds large collections and preserves duplicate identities, line fields and exact values',async()=>{
  const xml=envelope(Array.from({length:205},(_,i)=>`<VOUCHER><GUID>${i===200?'Q-0':'Q-'+i}</GUID><DATE>20270303</DATE><VOUCHERTYPENAME>Sales Quotation</VOUCHERTYPENAME><ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>PART-${i}</STOCKITEMNAME><AMOUNT>9007199254740993.12</AMOUNT><CUSTOM.LIST><VALUE>keep-${i}</VALUE></CUSTOM.LIST></ALLINVENTORYENTRIES.LIST></VOUCHER>`).join(''));
  const rows=[];const sql=async(strings,...values)=>{assert.match(strings.join('?'),/INSERT INTO tally_visibility_records/);const batch=values.find(Array.isArray);assert.ok(batch.length<=100);rows.push(...batch);return batch.map((_,i)=>({id:String(i)}));};sql.json=x=>x;
  const result=await replayVisibilityPayload(sql,{id:'payload',company_id:'company',session_id:'session',dataset:'salesDocumentsXml',content:xml,received_at:'2026-12-08T06:00:00Z'});
  assert.equal(result.indexed,410);assert.equal(result.quarantined,0);assert.equal(new Set(rows.map(r=>r.entity+':'+r.key)).size,410);
  assert.equal(rows[400].raw['ALLINVENTORYENTRIES.LIST'].AMOUNT['#text'],'9007199254740993.12');
  assert.equal(rows[400].raw['ALLINVENTORYENTRIES.LIST']['CUSTOM.LIST'].VALUE['#text'],'keep-200');
  assert.match(rows[400].key,/duplicate:/);
  let writes=0;const rejectSql=async()=>{writes++;throw Error('No write should occur');};rejectSql.json=x=>x;
  const malformed=await replayVisibilityPayload(rejectSql,{id:'payload',dataset:'salesDocumentsXml',content:xml.replace('</ENVELOPE>','<BROKEN></ENVELOPE>')});
  assert.ok(malformed.error);assert.equal(writes,0);
});

test('visibility replay writes bounded batches while retaining bad source rows and duplicate identities',async()=>{
  const xml=envelope(Array.from({length:205},(_,i)=>item(i===200?'PART-0':'PART-'+i,`<BASEUNITS>Nos</BASEUNITS><CUSTOM><CODE>${i}</CODE></CUSTOM><CLOSINGVALUE>${i===204?'bad':'1.00'}</CLOSINGVALUE>`)).join(''));
  const writes=[];
  const sql=async(strings,...values)=>{
    assert.match(strings.join('?'),/INSERT INTO tally_visibility_records/);
    const rows=values.find(Array.isArray);assert.ok(rows.length<=100);writes.push(rows);
    return rows.map((_,i)=>({id:String(i)}));
  };
  sql.json=x=>x;
  const result=await replayVisibilityPayload(sql,{id:'payload',company_id:'company',session_id:'session',dataset:'stockXml',content:xml,received_at:'2026-12-07T12:00:00Z'});
  assert.equal(result.indexed,205);assert.equal(result.entityRows,204);assert.equal(writes.length,3);
  const rows=writes.flat();assert.equal(new Set(rows.map(r=>r.key)).size,205);
  assert.equal(rows.find(r=>r.entity==='quarantined').stored.record_index,204);
  assert.equal(rows[200].raw.CUSTOM.CODE['#text'],'200');
});
