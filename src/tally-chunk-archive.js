import crypto from 'node:crypto';

/** Explicit manifest: the original bytes remain in the existing immutable upload chunks. */
export function chunkArchiveManifest({sessionId,dataset,sourceHash,sourceBytes,chunks,lastSequence}){
  if(!/^[0-9a-f-]{36}$/i.test(sessionId)||!/^\w+Xml$/.test(dataset)||!/^[0-9a-f]{64}$/i.test(sourceHash)||!Number.isSafeInteger(sourceBytes)||sourceBytes<0||!Number.isSafeInteger(chunks)||chunks<1||lastSequence!==chunks-1)throw new Error('Invalid retained chunk archive manifest.');
  return `<TALLY_CHUNK_ARCHIVE VERSION="1" SESSION_ID="${sessionId}" DATASET="${dataset}" SOURCE_SHA256="${sourceHash}" SOURCE_BYTES="${sourceBytes}" CHUNK_COUNT="${chunks}" LAST_SEQUENCE="${lastSequence}"/>`;
}
export function parseChunkArchiveManifest(value){
  if(typeof value!=='string'||value.length>1024)return null;
  const match=/^<TALLY_CHUNK_ARCHIVE VERSION="1" SESSION_ID="([0-9a-f-]{36})" DATASET="(\w+Xml)" SOURCE_SHA256="([0-9a-f]{64})" SOURCE_BYTES="(\d+)" CHUNK_COUNT="(\d+)" LAST_SEQUENCE="(\d+)"\/>$/i.exec(value);
  if(!match)return null;
  const result={sessionId:match[1],dataset:match[2],sourceHash:match[3],sourceBytes:Number(match[4]),chunks:Number(match[5]),lastSequence:Number(match[6])};
  try{chunkArchiveManifest(result);return result;}catch{return null;}
}
export function retainedPayloadDescription(row){
  const {manifest_content,...result}=row,manifest=parseChunkArchiveManifest(manifest_content??row.content);
  return manifest?{...result,bytes:manifest.sourceBytes,storageKind:'retained_chunks',sourceHash:manifest.sourceHash,chunkCount:manifest.chunks,note:'Original XML is retained in immutable upload chunks. Download assembles the original bytes; this small manifest is not the original export.'}:{...result,storageKind:'inline_xml'};
}
export async function hashRetainedChunks(readChunks){
  const hash=crypto.createHash('sha256');let carry='',bytes=0;
  for await(const raw of readChunks()){
    let value=carry+raw;carry='';if(/[\uD800-\uDBFF]$/.test(value)){carry=value.slice(-1);value=value.slice(0,-1);}hash.update(value,'utf8');bytes+=Buffer.byteLength(value);
  }
  if(carry){hash.update(carry);bytes+=Buffer.byteLength(carry);}
  return {sourceHash:hash.digest('hex'),sourceBytes:bytes};
}
