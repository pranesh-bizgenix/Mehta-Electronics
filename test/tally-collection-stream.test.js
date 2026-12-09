import {test} from 'node:test';import assert from 'node:assert/strict';import crypto from 'node:crypto';
import {chunkedCollectionBatches,validateChunkedCollection,retainedDatasetChunks} from '../src/tally-collection-stream.js';
import {parseCollection} from '../src/tally-import.js';import {replayVisibilityPayload} from '../src/tally-visibility-replay.js';
const envelope=body=>`<ENVELOPE><BODY><DATA><COLLECTION>${body}</COLLECTION></DATA></BODY></ENVELOPE>`;
const source=(xml,size)=>async function*(){for(let i=0;i<xml.length;i+=size)yield xml.slice(i,i+size);};

test('streamed record boundaries, typed fields, CDATA and control references match the existing parser',async()=>{
 const xml=envelope('<VOUCHER GUID="😀&gt;"><GUID TYPE="String">first</GUID><DATE>20270303</DATE><NARRATION><![CDATA[<VOUCHER>literal & words</VOUCHER>]]></NARRATION><CUSTOM>before&#00004;after &amp; safe</CUSTOM><LINES.LIST><AMOUNT>9007199254740993.12</AMOUNT></LINES.LIST></VOUCHER><VOUCHER><GUID>second</GUID></VOUCHER><VOUCHER/>');
 for(const size of [1,2,3,7,31,127,65536]){const rows=[];for await(const batch of chunkedCollectionBatches(source(xml,size),'VOUCHER',{batchSize:1}))rows.push(...batch);assert.deepEqual(rows,parseCollection(xml,'VOUCHER'));}
 for(const size of [1,2,31]){const validation=await validateChunkedCollection(source(xml,size),'VOUCHER');assert.equal(validation.contentHash,crypto.createHash('sha256').update(xml).digest('hex'));}
});
test('malformed late data, DTD and LINEERROR are rejected before publishing any record',async()=>{
 const valid=envelope(Array.from({length:201},(_,i)=>`<STOCKITEM NAME="P-${i}"/>`).join(''));
 for(const xml of [valid.replace('</ENVELOPE>','<BROKEN></ENVELOPE>'),'<!DOCTYPE ENVELOPE [<!ENTITY x "bad">]>'+envelope(''),'<ENVELOPE><LINEERROR>Denied</LINEERROR></ENVELOPE>','<OTHER/>']){
  const iterator=chunkedCollectionBatches(source(xml,127),'STOCKITEM');await assert.rejects(iterator.next());
 }
});
test('source error envelopes are rejected while a nested custom field named LINEERROR remains source data',async()=>{
 for(const xml of ['<ENVELOPE><BODY><DATA><LINEERROR>Denied</LINEERROR><COLLECTION/></DATA></BODY></ENVELOPE>',envelope('<VOUCHER><GUID>one</GUID></VOUCHER>') .replace('</DATA>','<LINEERROR>Denied</LINEERROR></DATA>')])await assert.rejects(chunkedCollectionBatches(source(xml,7),'VOUCHER').next());
 const xml=envelope('<VOUCHER><GUID>one</GUID><CUSTOM><LINEERROR>Reference text</LINEERROR><VOUCHER><GUID>nested</GUID></VOUCHER></CUSTOM></VOUCHER>'),rows=[];
 for await(const batch of chunkedCollectionBatches(source(xml,7),'VOUCHER'))rows.push(...batch);assert.equal(rows.length,1);assert.equal(rows[0].CUSTOM.LINEERROR['#text'],'Reference text');assert.equal(rows[0].CUSTOM.VOUCHER.GUID['#text'],'nested');
});
test('streamed visibility keeps all vouchers and nested fields while bounding every write',async()=>{
 const xml=envelope(Array.from({length:220},(_,i)=>`<VOUCHER><GUID>Q-${i}</GUID><VOUCHERTYPENAME>Sales Quotation</VOUCHERTYPENAME><CUSTOM.LIST><VALUE>${i}</VALUE></CUSTOM.LIST></VOUCHER>`).join(''));
 const written=[];const sql=async(strings,...values)=>{const rows=values.find(Array.isArray);assert.ok(rows.length<=100);written.push(...rows);return rows.map((_,i)=>({id:String(i)}));};sql.json=v=>v;
 const result=await replayVisibilityPayload(sql,{id:'payload',company_id:'company',session_id:'session',dataset:'salesDocumentsXml',readChunks:source(xml,313),received_at:'2026-12-08T06:00:00Z'});
 assert.equal(result.indexed,440);assert.equal(written[438].raw['CUSTOM.LIST'].VALUE['#text'],'219');
 let writes=0;const deny=async()=>{writes++;throw Error('Unexpected write');};deny.json=v=>v;
 const invalid=await replayVisibilityPayload(deny,{dataset:'salesDocumentsXml',readChunks:source(xml.replace('</ENVELOPE>','<BAD></ENVELOPE>'),313)});
 assert.ok(invalid.error);assert.equal(writes,0);
});
test('retained dataset reader stays scoped, reads bounded pages and rejects a missing sequence',async()=>{
 const calls=[];const sql=async(strings,...values)=>{calls.push(values);const next=values[2],last=values[3];return Array.from({length:Math.min(4,last-next+1)},(_,i)=>({sequence:next+i,content:String(next+i)}));};
 const chunks=[];for await(const chunk of retainedDatasetChunks(sql,'same-session','vouchersXml',8))chunks.push(chunk);
 assert.deepEqual(chunks,['0','1','2','3','4','5','6','7','8']);assert.equal(calls.length,3);assert.ok(calls.every(v=>v[0]==='same-session'&&v[1]==='vouchersXml'));
 await assert.rejects(async()=>{for await(const chunk of retainedDatasetChunks(async()=>[{sequence:1,content:'bad'}],'same-session','vouchersXml',1)){void chunk;}});
});
