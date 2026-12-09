import {test} from 'node:test';import assert from 'node:assert/strict';
import {chunkedCollectionWindow,validateChunkedCollection} from '../src/tally-collection-stream.js';
import {parseCollection,validateImportCheckpoint} from '../src/tally-import.js';
import {replayVisibilityPayload} from '../src/tally-visibility-replay.js';
import {createHash} from 'node:crypto';
const envelope=body=>'<ENVELOPE><BODY><DESC><CMPINFO><VOUCHER>99</VOUCHER></CMPINFO></DESC><DATA><COLLECTION>'+body+'</COLLECTION></DATA></BODY></ENVELOPE>';

test('hexadecimal control references normalize only the parsing view and retain exact source hash and cursors',async()=>{
 const xml=envelope('<VOUCHER><GUID>hex-one</GUID><NOTE>A&#x05;B&#x001F;C&#5;D&#x09;E&#10;F</NOTE></VOUCHER><VOUCHER><GUID>hex-two</GUID></VOUCHER>');
 for(const size of [1,2,7,31]){
  const chunks=Array.from({length:Math.ceil(xml.length/size)},(_,i)=>xml.slice(i*size,(i+1)*size));
  const read=cursor=>async function*(){for(let i=cursor?.sequence??0;i<chunks.length;i++)yield i===cursor?.sequence?chunks[i].slice(cursor.offset):chunks[i];};
  const valid=await validateChunkedCollection(read(null),'VOUCHER');assert.equal(valid.contentHash,createHash('sha256').update(xml).digest('hex'));
  const first=await chunkedCollectionWindow(read(null),'VOUCHER',{validated:true,limit:1});assert.equal(first.records[0].NOTE['#text'],'ABCD&#x09;E&#10;F');assert.equal(first.complete,false);
  const second=await chunkedCollectionWindow(read(first.cursor),'VOUCHER',{cursor:first.cursor,validated:true,limit:1});assert.equal(second.records[0].GUID['#text'],'hex-two');assert.equal(second.complete,true);
 }
});

test('record cursors resume original chunks across tags, Unicode, CDATA and stripped control references',async()=>{
 const xml=envelope(Array.from({length:7},(_,i)=>`<VOUCHER><GUID>source-${i}</GUID><NAME>₹😀&#4;&amp;${i}</NAME><NOTE><![CDATA[original <text>]]></NOTE><VALUE>${'x'.repeat(i+1)}</VALUE></VOUCHER>`).join('\n&#4;\n'));
 const expected=parseCollection(xml,'VOUCHER');
 for(const size of [1,2,3,7,31,128,4096]){
  const chunks=Array.from({length:Math.ceil(xml.length/size)},(_,i)=>xml.slice(i*size,(i+1)*size));
  const read=cursor=>async function*(){for(let i=cursor?.sequence??0;i<chunks.length;i++)yield i===cursor?.sequence?chunks[i].slice(cursor.offset):chunks[i];};
  await validateChunkedCollection(read(null),'VOUCHER');
  const found=[];let cursor=null,complete=false,previous=-1;
  for(let calls=0;calls<10&&!complete;calls++){
   const window=await chunkedCollectionWindow(read(cursor),'VOUCHER',{cursor,limit:2,validated:true});
   found.push(...window.records);complete=window.complete;
   if(window.cursor){const absolute=window.cursor.sequence*size+window.cursor.offset;assert.ok(absolute>previous);assert.ok(window.cursor.offset>=0&&window.cursor.offset<=chunks[window.cursor.sequence].length);previous=absolute;cursor=window.cursor;}
  }
  assert.equal(complete,true);assert.deepEqual(found,expected);
 }
 await assert.rejects(chunkedCollectionWindow(async function*(){yield xml;},'VOUCHER'),/validated frozen source/);
});

test('window byte limit preserves an oversized single record and resumes the following record',async()=>{
 const xml=envelope('<VOUCHER><GUID>a</GUID><VALUE>'+'x'.repeat(1024)+'</VALUE></VOUCHER><VOUCHER><GUID>b</GUID></VOUCHER>');
 const first=await chunkedCollectionWindow(async function*(){yield xml;},'VOUCHER',{validated:true,maxBytes:100});
 assert.equal(first.records.length,1);assert.equal(first.complete,false);
 const second=await chunkedCollectionWindow(async function*(){yield xml.slice(first.cursor.offset);},'VOUCHER',{cursor:first.cursor,validated:true,maxBytes:100});
 assert.equal(second.complete,true);assert.equal(second.records[0].GUID['#text'],'b');
});

test('Windows line endings and split surrogate pairs keep original checkpoint positions',async()=>{
 const xml=envelope(Array.from({length:5},(_,i)=>`<VOUCHER>\r\n<GUID>crlf-${i}</GUID><NOTE>\u20b9\uD83D\uDE00&#4;${i}</NOTE>\r\n</VOUCHER>`).join('\r\n'));
 const chunks=Array.from({length:Math.ceil(xml.length/13)},(_,i)=>xml.slice(i*13,(i+1)*13));
 const found=[];let cursor=null,complete=false;
 for(let step=0;step<6&&!complete;step++){
  const next=await chunkedCollectionWindow(async function*(){for(let i=cursor?.sequence??0;i<chunks.length;i++)yield i===cursor?.sequence?chunks[i].slice(cursor.offset):chunks[i];},'VOUCHER',{cursor,limit:1,validated:true});
  found.push(...next.records);cursor=next.cursor;complete=next.complete;
 }
 assert.equal(complete,true);assert.deepEqual(found,parseCollection(xml,'VOUCHER'));
});

test('persisted checkpoint validation rejects corrupted counters, cursor scopes and duplicate identity state',()=>{
 const good={version:1,sequence:1,offset:20,processed:2,businessProcessed:2,sourceHash:'a'.repeat(64),seen:[['vouchers:a',1],['quotations:a',1],['vouchers:b',1],['quotations:b',1]],normalized:[]};
 assert.equal(validateImportCheckpoint(good,2),good);assert.equal(validateImportCheckpoint(null,2),null);
 for(const change of [{version:2},{sequence:3},{offset:-1},{offset:6000001},{processed:-1},{businessProcessed:3},{sourceHash:'not-a-hash'},{seen:[['a',1],['a',1]]},{seen:[['a',3]]},{normalized:[['code',['a','b','c']]]}])assert.throws(()=>validateImportCheckpoint({...good,...change},2));
});

test('separate voucher windows retain duplicate numbering, exact fields and quarantine positions',async()=>{
 const records=parseCollection(envelope('<VOUCHER><GUID>q</GUID><VOUCHERTYPENAME>Sales Quotation</VOUCHERTYPENAME></VOUCHER><VOUCHER><GUID>q</GUID><VOUCHERTYPENAME>Sales Quotation</VOUCHERTYPENAME><AMOUNT>9007199254740993.12</AMOUNT></VOUCHER>'),'VOUCHER');
 const rows=[],sql=async(strings,...values)=>{const batch=values.find(Array.isArray);rows.push(...batch);return batch.map((_,i)=>({id:String(i)}));};sql.json=x=>x;
 const payload={id:'payload',company_id:'company',session_id:'session',dataset:'vouchersXml',received_at:'2026-12-08T00:00:00Z'},seen=new Map();
 const first=await replayVisibilityPayload(sql,{...payload,records:records.slice(0,1),seen,businessOffset:0});
 const restored=new Map(JSON.parse(JSON.stringify([...seen])));
 const second=await replayVisibilityPayload(sql,{...payload,records:records.slice(1),seen:restored,businessOffset:first.businessRecords});
 assert.equal(first.processedRecords+second.processedRecords,2);assert.equal(rows.length,4);assert.equal(new Set(rows.map(r=>r.entity+':'+r.key)).size,4);assert.match(rows[2].key,/duplicate:/);assert.equal(rows[2].raw.AMOUNT['#text'],'9007199254740993.12');
});
