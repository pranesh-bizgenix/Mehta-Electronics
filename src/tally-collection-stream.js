import crypto from 'node:crypto';
import sax from 'sax';
import {XMLParser} from 'fast-xml-parser';

export const invalidTallyCharacters = () => /&#(?:0*[0-8]|0*11|0*12|0*1[4-9]|0*2[0-9]|0*3[01]|[xX](?:0*[0-8bBcCeEfF]|0*1[0-9a-fA-F]));|[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g;
export const cleanXml = xml => xml.replace(invalidTallyCharacters(),'');
const decoder=new XMLParser({ignoreAttributes:false,parseTagValue:false,parseAttributeValue:false,trimValues:false,alwaysCreateTextNode:true});
export const TALLY_COLLECTION_TAGS=Object.freeze({ledgersXml:'LEDGER',stockXml:'STOCKITEM',groupsXml:'GROUP',vouchersXml:'VOUCHER',salesDocumentsXml:'VOUCHER',salesOrdersXml:'VOUCHER',purchaseOrdersXml:'VOUCHER',logisticsDocumentsXml:'VOUCHER'});

function positionedClean(text){
  const cuts=[];let removed=0;
  const cleaned=text.replace(invalidTallyCharacters(),(match,at)=>{cuts.push({at:at-removed,removed:removed+=match.length});return '';});
  return {text:cleaned,original:position=>{let lo=0,hi=cuts.length;while(lo<hi){const mid=(lo+hi)>>>1;if(cuts[mid].at<=position)lo=mid+1;else hi=mid;}return position+(lo?cuts[lo-1].removed:0);}};
}

async function* cleanedChunks(readChunks,hash,{positions=false,startSequence=0,startOffset=0}={}){
  let carry='',hashCarry='',originalAt=0,cleanAt=0,rawAt=0,sequence=startSequence;
  for await(const raw of readChunks()){
    if(typeof raw!=='string')throw new Error('Invalid retained XML chunk.');
    if(hash){let original=hashCarry+raw;hashCarry='';if(/[\uD800-\uDBFF]$/.test(original)){hashCarry=original.slice(-1);original=original.slice(0,-1);}hash.update(original,'utf8');}
    const rawStart=rawAt;rawAt+=raw.length;
    let text=carry+raw;carry='';const amp=text.lastIndexOf('&');
    if(amp>=0&&text.length-amp<=4096&&/^&(?:#(?:x[0-9a-f]*|[0-9]*)?|[a-z]*)$/i.test(text.slice(amp))){carry=text.slice(amp);text=text.slice(0,amp);}
    if(text){
      if(positions){
        const block=positionedClean(text),originalBase=originalAt,cleanBase=cleanAt,current=sequence;
        yield {text:block.text,cursorAt:position=>({sequence:current,offset:originalBase+block.original(position-cleanBase)-rawStart+(current===startSequence?startOffset:0)})};
        cleanAt+=block.text.length;originalAt+=text.length;
      }else yield cleanXml(text);
    }
    sequence++;
  }
  if(hashCarry)hash?.update(hashCarry,'utf8');
  if(carry){if(positions)throw new Error('Incomplete retained XML entity at the source boundary.');yield cleanXml(carry);}
}

async function* fragments(readChunks,kind,emit,hash,{cursor,startSequence=0,startOffset=0,wrapped=false}={}){
  if(!['LEDGER','STOCKITEM','GROUP','VOUCHER'].includes(kind))throw new Error('Unsupported streamed collection.');
  const reader=sax.parser(true,{position:true,trim:false,normalize:false,strictEntities:true});
  const prefix=wrapped?'<ENVELOPE><BODY><DATA><COLLECTION>':'';
  const stack=[],ready=[];let root=false,buffer=prefix,base=0,start=-1,errorDepth=0,errorText='',cursorAt;
  reader.ondoctype=()=>{throw new Error('DTD declarations are not supported in Tally collections.');};
  reader.onerror=()=>{throw new Error('Malformed XML; original retained chunks were not changed.');};
  reader.onopentag=node=>{
    if(!stack.length){if(node.name!=='ENVELOPE')throw new Error('Missing Tally ENVELOPE.');root=true;}
    if(emit&&node.name===kind&&stack.length===4&&stack[0]==='ENVELOPE'&&stack[1]==='BODY'&&stack[2]==='DATA'&&stack[3]==='COLLECTION')start=reader.startTagPosition-1;
    stack.push(node.name);
    if(node.name==='LINEERROR'&&(stack.length===2&&stack[0]==='ENVELOPE'||stack.length===4&&stack[0]==='ENVELOPE'&&stack[1]==='BODY'&&stack[2]==='DATA')){errorDepth=stack.length;errorText='';}
  };
  const text=value=>{if(errorDepth)errorText+=value;};reader.ontext=text;reader.oncdata=text;
  reader.onclosetag=name=>{
    if(errorDepth===stack.length){if(errorText)throw new Error('Tally returned LINEERROR; inspect retained source.');errorDepth=0;}
    if(emit&&name===kind&&stack.length===5&&stack[0]==='ENVELOPE'&&stack[1]==='BODY'&&stack[2]==='DATA'&&stack[3]==='COLLECTION'&&start>=0){
      if(start<base)throw new Error('Retained record boundary is unavailable.');
      const xml=buffer.slice(start-base,reader.position-base);
      ready.push(cursor?{xml,cursor:cursorAt(reader.position-prefix.length)}:xml);start=-1;
    }
    stack.pop();
  };
  if(prefix)reader.write(prefix);
  for await(const block of cleanedChunks(readChunks,hash,{positions:Boolean(cursor),startSequence,startOffset})){
    const chunk=cursor?block.text:block;if(cursor)cursorAt=block.cursorAt;
    if(emit)buffer+=chunk;
    reader.write(chunk);
    for(const fragment of ready)yield fragment;ready.length=0;
    if(emit){const keep=start>=0?start-base:reader.state===sax.STATE.TEXT?buffer.length:Math.max(0,buffer.lastIndexOf('<'));buffer=buffer.slice(keep);base+=keep;}
    await new Promise(resolve=>setImmediate(resolve));
  }
  reader.close();for(const fragment of ready)yield fragment;
  if(!root)throw new Error('Missing Tally ENVELOPE.');
}

/** A bounded, resumable record window. Cursor points into the ORIGINAL frozen
 * chunk, before XML sanitation. Synthetic parent tags are parsing context only;
 * they are never stored as original source or included in its hash. */
export async function chunkedCollectionWindow(readChunks,kind,{cursor=null,limit=500,maxBytes=16*1024*1024,validated=false}={}){
  if(!validated)throw new Error('A fully validated frozen source is required before resuming records.');
  if(!Number.isSafeInteger(limit)||limit<1||limit>1000||!Number.isSafeInteger(maxBytes)||maxBytes<1)throw new Error('Invalid source record window.');
  const records=[];let bytes=0,nextCursor=cursor;
  for await(const item of fragments(readChunks,kind,true,null,{cursor:true,startSequence:cursor?.sequence??0,startOffset:cursor?.offset??0,wrapped:Boolean(cursor)})){
    if(records.length&&(records.length>=limit||bytes+Buffer.byteLength(item.xml)>maxBytes))return {records,cursor:nextCursor,complete:false};
    const raw=decoder.parse(item.xml)[kind];
    if(raw&&typeof raw==='object'){records.push(raw);bytes+=Buffer.byteLength(item.xml);}
    nextCursor=item.cursor;
  }
  return {records,cursor:nextCursor,complete:true};
}

/** Validate the entire immutable source before any record is published. */
export async function validateChunkedCollection(readChunks,kind){
  const hash=crypto.createHash('sha256');for await(const unused of fragments(readChunks,kind,false,hash)){void unused;}
  return {contentHash:hash.digest('hex')};
}

/** Re-open the same chunks; memory contains a chunk and a bounded record batch. */
export async function* chunkedCollectionBatches(readChunks,kind,{validated=false,batchSize=100}={}){
  if(!Number.isSafeInteger(batchSize)||batchSize<1||batchSize>250)throw new Error('Invalid streamed batch size.');
  if(!validated)await validateChunkedCollection(readChunks,kind);
  let batch=[];
  for await(const fragment of fragments(readChunks,kind,true)){
    const row=decoder.parse(fragment)[kind];if(!row||typeof row!=='object')continue;
    batch.push(row);if(batch.length===batchSize){yield batch;batch=[];}
  }
  if(batch.length)yield batch;
}

/** Existing session chunks remain the canonical retained source; no worker/storage is added. */
export async function* retainedDatasetChunks(sql,sessionId,field,last,{cursor=null,pageSize=4}={}){
  let next=cursor?.sequence??0;
  if(!Number.isSafeInteger(next)||next<0||next>last||!Number.isSafeInteger(cursor?.offset??0)||(cursor?.offset??0)<0||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>4)throw new Error('Invalid retained source cursor.');
  while(next<=last){
    const rows=await sql`SELECT sequence,content FROM tally_upload_chunks WHERE session_id=${sessionId} AND field_name=${field} AND sequence>=${next} AND sequence<=${last} ORDER BY sequence LIMIT ${pageSize}`;
    if(!rows.length)throw new Error('Missing retained upload chunk.');
    for(const row of rows){if(row.sequence!==next++)throw new Error('Retained XML chunk sequence is incomplete.');if(cursor&&row.sequence===cursor.sequence){if(cursor.offset>row.content.length)throw new Error('Retained source offset exceeds its chunk.');yield row.content.slice(cursor.offset);}else yield row.content;}
  }
}
