import {test} from 'node:test';import assert from 'node:assert/strict';import crypto from 'node:crypto';import {EventEmitter} from 'node:events';
import {chunkArchiveManifest,parseChunkArchiveManifest,retainedPayloadDescription,hashRetainedChunks} from '../src/tally-chunk-archive.js';
import {downloadRetainedPayload,PAYLOAD_CHUNK_BYTES} from '../src/tally-payload-download.js';

test('chunk archive explicitly describes original storage and preserves both stored and source hashes',async()=>{
 const original='<ENVELOPE>₹😀 exact 9007199254740993.12</ENVELOPE>',hash=crypto.createHash('sha256').update(original).digest('hex');
 const data={sessionId:'00000000-0000-4000-8000-000000000001',dataset:'vouchersXml',sourceHash:hash,sourceBytes:Buffer.byteLength(original),chunks:2,lastSequence:1};
 const text=chunkArchiveManifest(data);assert.deepEqual(parseChunkArchiveManifest(text),data);assert.ok(text.length<1024);
 const description=retainedPayloadDescription({content:text,bytes:text.length});assert.equal(description.bytes,data.sourceBytes);assert.equal(description.storageKind,'retained_chunks');assert.equal(description.content,text);
 assert.equal(retainedPayloadDescription({content:original}).storageKind,'inline_xml');assert.equal(parseChunkArchiveManifest('<ENVELOPE/>'),null);assert.throws(()=>chunkArchiveManifest({...data,lastSequence:2}));
 const read=async function*(){for(let i=0;i<original.length;i++)yield original.slice(i,i+1);};assert.deepEqual(await hashRetainedChunks(read),{sourceHash:hash,sourceBytes:data.sourceBytes});
});

test('original chunk-backed XML downloads byte-exactly and rejects corrupt source before headers',async()=>{
 const company='00000000-0000-4000-8000-000000000002',session='00000000-0000-4000-8000-000000000001',id='00000000-0000-4000-8000-000000000003';
 const original='<ENVELOPE>😀'+('₹ source '.repeat(40000))+'</ENVELOPE>',split=original.indexOf('😀')+1,parts=[original.slice(0,split),original.slice(split)],hash=crypto.createHash('sha256').update(original).digest('hex');
 for(const corrupt of [false,true]){
  const manifest=chunkArchiveManifest({sessionId:session,dataset:'vouchersXml',sourceHash:corrupt?'0'.repeat(64):hash,sourceBytes:Buffer.byteLength(original),chunks:2,lastSequence:1});
  const statements=[],received=[];let ended=false,headers;
  const db={withConnection:fn=>fn(),exec:async sql=>statements.push(sql),prepare:sql=>({get:async()=>sql.startsWith('SELECT id,name')?{id:company,name:'VERIFY-source'}:{id,session_id:session,dataset:'vouchersXml',bytes:manifest.length,manifest_content:manifest},all:async(...values)=>{assert.ok(sql.includes('tally_upload_chunks'));const next=values[2];return next<2?[{sequence:next,content:parts[next]}]:[];}})};
  const response=new EventEmitter();Object.assign(response,{writeHead:(status,h)=>{assert.equal(status,200);headers=h;response.headersSent=true;},write:chunk=>{assert.ok(chunk.length<=PAYLOAD_CHUNK_BYTES);received.push(chunk);return true;},end:()=>{ended=true;},destroy:()=>{response.destroyed=true;}});
  const run=()=>downloadRetainedPayload(db,new URL('https://example.invalid/api?companyId='+company),id,{id:1,role:'OWNER'},response);
  if(corrupt){await assert.rejects(run,/integrity/);assert.equal(headers,undefined);assert.ok(statements.includes('ROLLBACK'));}
  else{await run();assert.deepEqual(Buffer.concat(received),Buffer.from(original));assert.equal(headers['x-source-sha256'],hash);assert.equal(headers['content-length'],String(Buffer.byteLength(original)));assert.equal(ended,true);assert.ok(statements.includes('COMMIT'));}
 }
});
