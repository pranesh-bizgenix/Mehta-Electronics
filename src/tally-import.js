import {TALLY_LOGISTICS_VOUCHER_TYPES} from '../public/tally-entity-descriptors.js';
import crypto from 'node:crypto';
import sax from 'sax';
import {cleanXml,invalidTallyCharacters,validateChunkedCollection,chunkedCollectionBatches,chunkedCollectionWindow,retainedDatasetChunks,TALLY_COLLECTION_TAGS} from './tally-collection-stream.js';
export {cleanXml} from './tally-collection-stream.js';
import {chunkArchiveManifest,parseChunkArchiveManifest} from './tally-chunk-archive.js';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { replayVisibilityPayload, indexCompanyMetadata, isTallyVoucherCount } from './tally-visibility-replay.js';
import { tallySalesDocumentKind } from './tally-sales-documents.js';

const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const parser = new XMLParser({ ignoreAttributes:false, parseTagValue:false, parseAttributeValue:false, trimValues:false, alwaysCreateTextNode:true });
export const scalar = value => value == null ? null : typeof value === 'object' ? scalar(value['#text']) : String(value);
const field = (record, name) => scalar(record[name]);
const first = (record, names) => names.map(name=>field(record,name)).find(value=>value!=null && value.trim()!=='') || null;
const exactName = record => scalar(record['@_NAME']) ?? first(record,['NAME','PARTNO']);
const matching = value => value.toUpperCase().replace(/[^A-Z0-9]/g,'');
const arrays = value => value==null?[]:Array.isArray(value)?value:[value];

export function parseCollection(xml, kind) {
  const cleaned=cleanXml(xml);
  const validation=XMLValidator.validate(cleaned);
  if(validation!==true) throw new Error(`Malformed XML: ${validation.err.msg.slice(0,160)}`);
  const document=parser.parse(cleaned);
  if(!Object.hasOwn(document,'ENVELOPE'))throw new Error('Missing Tally ENVELOPE.');
  const envelope=document.ENVELOPE || {};
  const lineError=scalar(envelope.BODY?.DATA?.LINEERROR) || scalar(envelope.LINEERROR);
  if(lineError)throw new Error('Tally returned LINEERROR; inspect retained raw payload.');
  const collections=arrays(envelope.BODY?.DATA?.COLLECTION);
  return collections.flatMap(collection=>arrays(collection?.[kind])).filter(record=>record && typeof record==='object');
}

// A strict streaming scan locates original record fragments without building a
// full document tree. Parse each fragment with the existing field parser so
// attributes, custom lists, whitespace and exact scalar values stay unchanged.
function masterXmlSource(xml,kind,batchSize){
  if(!['LEDGER','STOCKITEM','GROUP','VOUCHER'].includes(kind)||!Number.isSafeInteger(batchSize)||batchSize<1||batchSize>250)throw new Error('Invalid collection batch.');
  const cuts=[];let removed=0,match;
  const invalid=invalidTallyCharacters();
  while((match=invalid.exec(xml))){const from=match.index,clean=from-removed;removed+=match[0].length;cuts.push({from,to:from+match[0].length,clean,removed});}
  const original=offset=>{let lo=0,hi=cuts.length;while(lo<hi){const mid=(lo+hi)>>>1;if(cuts[mid].clean<=offset)lo=mid+1;else hi=mid;}return offset+(lo?cuts[lo-1].removed:0);};
  function* chunks(){
    let at=0,index=0;
    while(at<xml.length){let end=Math.min(at+65536,xml.length);const pieces=[];
      while(index<cuts.length&&cuts[index].from<end){const cut=cuts[index++];pieces.push(xml.slice(at,cut.from));at=cut.to;end=Math.max(end,at);}
      pieces.push(xml.slice(at,end));at=end;yield pieces.join('');
    }
  }
  return {xml,original,chunks};
}

function* masterFragments(source,kind,emit,cooperative=false){
  const reader=sax.parser(true,{position:true,trim:false,normalize:false,strictEntities:true});
  const stack=[],ready=[];let root=false,start=-1,errorDepth=0,errorText='';
  reader.ondoctype=()=>{throw new Error('DTD declarations are not supported in master collections.');};
  reader.onerror=()=>{throw new Error('Malformed XML; original master collection retained.');};
  reader.onopentag=node=>{
    if(!stack.length){if(node.name!=='ENVELOPE')throw new Error('Missing Tally ENVELOPE.');root=true;}
    if(emit&&node.name===kind&&stack.join('/')==='ENVELOPE/BODY/DATA/COLLECTION')start=reader.startTagPosition-1;
    stack.push(node.name);
    if(['ENVELOPE/LINEERROR','ENVELOPE/BODY/DATA/LINEERROR'].includes(stack.join('/'))){errorDepth=stack.length;errorText='';}
  };
  const text=value=>{if(errorDepth)errorText+=value;};reader.ontext=text;reader.oncdata=text;
  reader.onclosetag=name=>{
    if(errorDepth===stack.length){if(errorText)throw new Error('Tally returned LINEERROR; inspect retained raw payload.');errorDepth=0;}
    if(emit&&name===kind&&stack.join('/')===`ENVELOPE/BODY/DATA/COLLECTION/${kind}`&&start>=0){ready.push([source.original(start),source.original(reader.position)]);start=-1;}
    stack.pop();
  };
  let turns=0;
  for(const chunk of source.chunks()){
    reader.write(chunk);
    for(const [from,to] of ready)yield source.xml.slice(from,to);
    ready.length=0;
    if(cooperative&&++turns%16===0)yield null;
  }
  reader.close();
  for(const [from,to] of ready)yield source.xml.slice(from,to);
  if(!root)throw new Error('Missing Tally ENVELOPE.');
}

export function* collectionBatches(xml,kind,batchSize=100){
  const source=masterXmlSource(xml,kind,batchSize);
  // Complete validation precedes any insert, including malformed late records.
  for(const ignored of masterFragments(source,kind,false)){void ignored;}
  let batch=[];
  for(const fragment of masterFragments(source,kind,true)){
    const record=parser.parse(cleanXml(fragment))[kind];
    if(!record||typeof record!=='object')continue;
    batch.push(record);
    if(batch.length===batchSize){yield batch;batch=[];}
  }
  if(batch.length)yield batch;
}

export async function* collectionBatchesAsync(xml,kind,batchSize=100){
  const source=masterXmlSource(xml,kind,batchSize);
  const yieldTurn=()=>new Promise(resolve=>setImmediate(resolve));
  for(const ignored of masterFragments(source,kind,false,true)){void ignored;await yieldTurn();}
  let batch=[];
  for(const fragment of masterFragments(source,kind,true,true)){
    if(fragment===null){await yieldTurn();continue;}
    const record=parser.parse(cleanXml(fragment))[kind];
    if(!record||typeof record!=='object')continue;
    batch.push(record);
    if(batch.length===batchSize){yield batch;batch=[];}
  }
  if(batch.length)yield batch;
}

export const isStructuredVoucher=record=>Boolean(record&&(first(record,['GUID','MASTERID','DATE','VOUCHERTYPENAME'])||record['ALLLEDGERENTRIES.LIST']));

export function parseStructuredVouchers(xml) {
  const cleaned=cleanXml(xml);
  if(XMLValidator.validate(cleaned)!==true)throw new Error('Malformed voucher XML.');
  const envelope=parser.parse(cleaned).ENVELOPE;
  return arrays(envelope?.BODY?.DATA?.COLLECTION).flatMap(collection=>arrays(collection?.VOUCHER))
    .filter(isStructuredVoucher);
}

export function moneyValue(value) {
  if(value==null || value.trim()==='')return null;
  const plain=value.trim().replaceAll(',','').replace(/\s*(Dr|Cr)\s*$/i,'').trim();
  if(!/^[+-]?\d{1,16}(?:\.\d+)?$/.test(plain))throw new Error('Invalid delivered money value; original retained in quarantine.');
  // Pass decimal text to PostgreSQL NUMERIC. Do not convert money through Number.
  return plain;
}
const drCr=value=>value?.match(/\b(Dr|Cr)\s*$/i)?.[1]?.replace(/^dr$/i,'Dr').replace(/^cr$/i,'Cr') || null;
const address = record => {
  const lines=arrays(record['ADDRESS.LIST']).flatMap(list=>arrays(list?.ADDRESS)).map(scalar).filter(Boolean);
  return lines.length?lines.join('\n'):field(record,'ADDRESS');
};

export function prepareMasterRecords(records, kind, companyId, sessionId,{seen=new Map(),normalized=new Map(),offset=0,matchingWarnings=true}={}) {
  const warnings=[], bad=[], good=[];
  records.forEach((raw,localIndex)=>{
    const index=offset+localIndex;
    try {
      const name=exactName(raw);
      if(!name || !name.trim())throw new Error('Record has no original Tally name.');
      const base=kind==='items'?`name:${name}`:`${field(raw,'GUID')?'guid:'+field(raw,'GUID'):field(raw,'MASTERID')?'master:'+field(raw,'MASTERID'):'name:'+name}`;
      const duplicate=seen.get(base)||0;seen.set(base,duplicate+1);
      const sourceKey=duplicate?`${base}\u001fduplicate:${digest(JSON.stringify(raw))}:${duplicate}`:base;
      if(duplicate)warnings.push({key:`duplicate:${sourceKey}`,message:'Repeated source identity retained as a separate record.',names:[name]});
      const row={id:digest(`${companyId}\u0000${sourceKey}`),company_id:companyId,source_key:sourceKey,name,
        parent_name:field(raw,'PARENT'),raw_record:raw,session_id:sessionId};
      if(kind==='items') {
        Object.assign(row,{normalized_part_number:matching(name),base_unit:field(raw,'BASEUNITS'),description:first(raw,['DESCRIPTION','BASICUSERDESCRIPTION']),hsn:first(raw,['HSNCODE','GSTHSNCODE']),
          closing_quantity_text:field(raw,'CLOSINGBALANCE'),closing_rate_text:field(raw,'CLOSINGRATE'),closing_value:moneyValue(field(raw,'CLOSINGVALUE')),dr_cr:drCr(field(raw,'CLOSINGVALUE'))});
        const names=normalized.get(row.normalized_part_number)||[];names.push(name);normalized.set(row.normalized_part_number,names);
      } else {
        Object.assign(row,{tally_guid:field(raw,'GUID'),master_id:field(raw,'MASTERID'),alter_id:field(raw,'ALTERID'),opening_balance:moneyValue(field(raw,'OPENINGBALANCE')),closing_balance:moneyValue(field(raw,'CLOSINGBALANCE')),dr_cr:drCr(field(raw,'CLOSINGBALANCE'))});
        if(kind==='ledgers')Object.assign(row,{gstin:first(raw,['PARTYGSTIN','GSTIN']),pan:first(raw,['INCOMETAXNUMBER','PAN']),phone:first(raw,['LEDGERMOBILE','LEDGERPHONE','PHONE']),email:first(raw,['EMAIL','EMAILID']),address:address(raw),contact_person:first(raw,['LEDGERCONTACT','CONTACTPERSON'])});
      }
      good.push({row,index,raw});
    }catch(error){bad.push({index,raw,reason:error.message});}
  });
  if(matchingWarnings)for(const [key,names] of normalized)if(new Set(names).size>1)warnings.push({key:`matching:${key}`,message:'Distinct original names share a normalized part number; all retained.',names:[...new Set(names)]});
  return {good,bad,warnings};
}

async function audit(tx, id, action, value) {
  await tx`INSERT INTO audit_logs(entity,record_id,action,new_value) VALUES('TALLY_CONNECTOR',${id},${action},${JSON.stringify(value)})`;
}

async function upsertRecords(tx,table,records,quarantine) {
  const write=async rows=>{
    const columns=Object.keys(rows[0]);
    // Historical imported rows are immutable. New snapshots live in the
    // append-only visibility index, replayed from immutable payloads below.
    await tx`INSERT INTO ${tx(table)} ${tx(rows,columns)} ON CONFLICT(company_id,source_key) DO NOTHING`;
  };
  let count=0;
  for(let start=0;start<records.length;start+=250){
    const batch=records.slice(start,start+250);
    await tx`SAVEPOINT master_batch`;
    try{await write(batch.map(item=>item.row));count+=batch.length;await tx`RELEASE SAVEPOINT master_batch`;}
    catch {
      await tx`ROLLBACK TO SAVEPOINT master_batch`;
      for(const item of batch){
        await tx`SAVEPOINT master_row`;
        try{await write([item.row]);count++;await tx`RELEASE SAVEPOINT master_row`;}
        catch(error){await tx`ROLLBACK TO SAVEPOINT master_row`;await quarantine({...item,reason:`Database rejected record (${error.code||'unknown'}); original retained.`});}
      }
      await tx`RELEASE SAVEPOINT master_batch`;
    }
  }
  return count;
}

export function summarizeDatasetReceipts(summary,receipts){
  const datasets=Object.fromEntries(receipts.map(r=>[r.dataset,{...summary.datasets?.[r.dataset],status:r.status,payloadCount:r.payload_count,imported:r.imported_count,quarantined:r.quarantined_count,error:r.error}]));
  return {...summary,datasets,customers:datasets.ledgersXml?.imported||0,items:datasets.stockXml?.imported||0,groups:datasets.groupsXml?.imported||0,
    vouchers:['vouchersXml','salesDocumentsXml','salesOrdersXml','purchaseOrdersXml','logisticsDocumentsXml'].reduce((total,key)=>total+(datasets[key]?.payloadCount||0),0),
    quarantined:receipts.reduce((total,row)=>total+row.quarantined_count,0)};
}

export function validateImportCheckpoint(value,last){
  if(value==null)return null;
  const integer=n=>Number.isSafeInteger(n)&&n>=0;
  const pairs=(rows,check,max=value.processed)=>Array.isArray(rows)&&rows.length<=max&&rows.every(row=>Array.isArray(row)&&row.length===2&&typeof row[0]==='string'&&check(row[1]))&&new Set(rows.map(row=>row[0])).size===rows.length;
  if(typeof value!=='object'||value.version!==1||!integer(value.sequence)||value.sequence>last||!integer(value.offset)||value.offset>6000000||!integer(value.processed)||!integer(value.businessProcessed)||value.businessProcessed>value.processed||!/^[0-9a-f]{64}$/i.test(value.sourceHash)||!pairs(value.seen,n=>integer(n)&&n>0&&n<=value.processed,2*value.processed)||!pairs(value.normalized,names=>Array.isArray(names)&&names.length<=value.processed&&names.every(name=>typeof name==='string')))throw new Error('Invalid persisted source checkpoint; retained source requires review.');
  if(value.seen.reduce((sum,[,n])=>sum+n,0)>2*value.processed||value.normalized.reduce((sum,[,names])=>sum+names.length,0)>value.processed)throw new Error('Source checkpoint counters exceed processed records.');
  return value;
}

export async function importTallySession(db,sessionId,{replay=false,stepwise=false,recordWindowLimit=100,streamThresholdBytes=32*1024*1024,requiredDatasets=['ledgersXml','stockXml','groupsXml','vouchersXml','balanceSheetXml','profitAndLossXml','billsReceivableXml','billsPayableXml']}={}) {
  // Lower thresholds permit bounded deterministic fixtures and earlier streaming;
  // callers cannot raise the production memory ceiling through this option.
  if(!Number.isSafeInteger(streamThresholdBytes)||streamThresholdBytes<1||streamThresholdBytes>32*1024*1024)throw new Error('Invalid collection streaming threshold.');
  if(!Number.isSafeInteger(recordWindowLimit)||recordWindowLimit<1||recordWindowLimit>250)throw new Error('Invalid source record window limit.');
  try {
    return await db.sql.begin(async tx=>{
      await tx`SET LOCAL idle_in_transaction_session_timeout='5min'`;
      await tx`SELECT pg_advisory_xact_lock(hashtext(${sessionId}))`;
      const [session]=await tx`SELECT * FROM tally_upload_sessions WHERE id=${sessionId} FOR UPDATE`;
      if(!session)throw new Error('Upload session not found.');
      if(session.import_summary?.sourceVerification?.state==='REJECTED')throw Object.assign(new Error('This source export was rejected; capture a corrected export instead.'),{status:409,code:'SOURCE_VERIFICATION_REJECTED'});
      if(session.status==='stored' && session.import_summary && !replay)return session.import_summary;
      await tx`INSERT INTO tally_companies(id,name,tally_guid) VALUES(${crypto.randomUUID()},${session.company_name},${session.company_guid}) ON CONFLICT(name) DO NOTHING`;
      const [company]=await tx`SELECT id,tally_guid FROM tally_companies WHERE name=${session.company_name} FOR NO KEY UPDATE`;
      if(company.tally_guid&&(!session.company_guid||company.tally_guid.trim().toLowerCase()!==session.company_guid.trim().toLowerCase()))throw new Error('Tally company GUID does not match the imported company identity; upload retained without indexing.');
      const identityRecorded=!company.tally_guid&&Boolean(session.company_guid);
      if(identityRecorded){
        await tx`UPDATE tally_companies SET tally_guid=${session.company_guid} WHERE id=${company.id} AND tally_guid IS NULL`;
      }
      const datasets=await tx`SELECT field_name,count(*)::integer AS chunks,min(sequence) AS first,max(sequence) AS last,sum(octet_length(content)) AS bytes
        FROM tally_upload_chunks WHERE session_id=${sessionId} GROUP BY field_name ORDER BY field_name`;
      let summary={...(stepwise?session.import_summary:null),companyId:company.id,sessionId,datasets:stepwise?{...session.import_summary?.datasets}:{},customers:0,items:0,groups:0,vouchers:0,warnings:0,quarantined:0};
      const priorReceipts=stepwise&&!replay?await tx`SELECT dataset FROM tally_run_datasets WHERE session_id=${sessionId}`:[];
      const completed=new Set(priorReceipts.filter(row=>!summary.datasets[row.dataset]?.checkpoint).map(row=>row.dataset));
      const pending=stepwise?datasets.filter(row=>!completed.has(row.field_name)):datasets;
      if(stepwise)pending.sort((a,b)=>Number(Number(a.bytes)>streamThresholdBytes)-Number(Number(b.bytes)>streamThresholdBytes));
      const selected=stepwise?pending.slice(0,1):pending;
      await indexCompanyMetadata(tx,company.id,sessionId,session.created_at);
      for(const dataset of selected){
        const tag=TALLY_COLLECTION_TAGS[dataset.field_name];
        const streamed=Boolean(tag&&Number(dataset.bytes)>streamThresholdBytes&&dataset.first===0&&dataset.last+1===dataset.chunks);
        if(stepwise&&summary.datasets[dataset.field_name]?.checkpoint&&!streamed)throw new Error('Checkpoint source chunks are no longer contiguous; original source requires review.');
        const readChunks=()=>retainedDatasetChunks(tx,sessionId,dataset.field_name,dataset.last);
        const checkpoint=stepwise&&streamed?validateImportCheckpoint(summary.datasets[dataset.field_name]?.checkpoint,dataset.last):null;
        let contentHash,sourceHash,window=null;
        if(streamed){
          if(checkpoint){
            const [stored]=await tx`SELECT content FROM tally_raw_payloads WHERE session_id=${sessionId} AND dataset=${dataset.field_name} AND octet_length(content)<=1024 ORDER BY received_at DESC LIMIT 1`;
            const manifest=parseChunkArchiveManifest(stored?.content);
            if(!manifest||manifest.sessionId!==sessionId||manifest.dataset!==dataset.field_name||manifest.sourceHash!==checkpoint.sourceHash||manifest.chunks!==dataset.chunks||manifest.sourceBytes!==Number(dataset.bytes))throw new Error('Persisted checkpoint does not match the validated retained source.');
            sourceHash=manifest.sourceHash;
          }else sourceHash=(await validateChunkedCollection(readChunks,tag)).contentHash;
          const manifest=chunkArchiveManifest({sessionId,dataset:dataset.field_name,sourceHash,sourceBytes:Number(dataset.bytes),chunks:dataset.chunks,lastSequence:dataset.last});
          contentHash=digest(manifest);
          // The manifest is explicitly labelled; original XML stays in the
          // existing immutable chunks without a giant second database value.
          await tx`INSERT INTO tally_raw_payloads(id,company_id,session_id,run_id,dataset,content_hash,content,received_at)
            VALUES(${crypto.randomUUID()},${company.id},${sessionId},${session.sync_job_id},${dataset.field_name},${contentHash},${manifest},clock_timestamp()) ON CONFLICT DO NOTHING`;
        }else{
          const [source]=await tx`SELECT string_agg(content,'' ORDER BY sequence) AS content FROM tally_upload_chunks WHERE session_id=${sessionId} AND field_name=${dataset.field_name}`;
          dataset.content=source.content;contentHash=digest(dataset.content);
          await tx`INSERT INTO tally_raw_payloads(id,company_id,session_id,run_id,dataset,content_hash,content,received_at)
            VALUES(${crypto.randomUUID()},${company.id},${sessionId},${session.sync_job_id},${dataset.field_name},${contentHash},${dataset.content},clock_timestamp()) ON CONFLICT DO NOTHING`;
        }
        if(stepwise&&streamed){
          const cursor=checkpoint?{sequence:checkpoint.sequence,offset:checkpoint.offset}:null;
          window=await chunkedCollectionWindow(()=>retainedDatasetChunks(tx,sessionId,dataset.field_name,dataset.last,{cursor,pageSize:1}),tag,{cursor,validated:true,limit:recordWindowLimit});
        }
        async function* selectedBatches(){for(let at=0;at<window.records.length;at+=100)yield window.records.slice(at,at+100);}
        const batches=kind=>window?selectedBatches():streamed?chunkedCollectionBatches(readChunks,kind,{validated:true}):collectionBatchesAsync(dataset.content,kind);
        const savedSeen=new Map(checkpoint?.seen??[]),seen=new Map(savedSeen),normalized=new Map((checkpoint?.normalized??[]).map(([key,names])=>[key,[...names]]));
        let businessProcessed=checkpoint?.businessProcessed??0;
        let payloadCount=0,imported=0,quarantined=0,error=null,state='retained';
        try{
          if(dataset.first!==0 || dataset.last+1!==dataset.chunks)throw new Error('Missing chunk sequence; raw content retained.');
          const definition={ledgersXml:['ledgers','LEDGER','tally_ledgers'],stockXml:['items','STOCKITEM','tally_stock_items'],groupsXml:['groups','GROUP','tally_groups']}[dataset.field_name];
          if(definition){
            const [kind,element,table]=definition;
            const quarantine=async item=>{
              quarantined++;
              await tx`INSERT INTO tally_import_quarantine(id,company_id,session_id,dataset,record_index,reason,raw_record)
                VALUES(${crypto.randomUUID()},${company.id},${sessionId},${dataset.field_name},${item.index},${item.reason},${tx.json(item.raw)})
                ON CONFLICT(session_id,dataset,record_index) DO NOTHING`;
            };
            const warnings=async list=>{
              for(const warning of list)await tx`INSERT INTO tally_import_warnings(id,company_id,session_id,dataset,warning_key,message,details)
                VALUES(${crypto.randomUUID()},${company.id},${sessionId},${dataset.field_name},${warning.key},${warning.message},${tx.json(warning.names)}) ON CONFLICT(session_id,dataset,warning_key) DO UPDATE SET details=EXCLUDED.details`;
              summary.warnings+=list.length;
            };
            for await(const records of batches(element)){
              const prepared=prepareMasterRecords(records,kind,company.id,sessionId,{seen,normalized,offset:(checkpoint?.processed??0)+payloadCount,matchingWarnings:false});
              payloadCount+=records.length;
              for(const item of prepared.bad)await quarantine(item);
              imported+=await upsertRecords(tx,table,prepared.good,quarantine);
              await warnings(prepared.warnings);
              await new Promise(resolve=>setImmediate(resolve));
            }
            if(!window||window.complete)await warnings(prepareMasterRecords([],kind,company.id,sessionId,{seen,normalized}).warnings);
            summary[kind==='ledgers'?'customers':kind]=imported;
            state=quarantined?'partial':'imported';
          } else if(!(streamed&&dataset.field_name==='vouchersXml')&&['vouchersXml','salesDocumentsXml','salesOrdersXml','purchaseOrdersXml','logisticsDocumentsXml'].includes(dataset.field_name)) {
            let quotationCount=0,enquiryCount=0;
            for await(const batch of batches('VOUCHER')){
            const collected=batch.filter(record=>!isTallyVoucherCount(record));
            const records=collected.filter(isStructuredVoucher);payloadCount+=records.length;
            if(dataset.field_name==='logisticsDocumentsXml'&&(records.length!==collected.length||records.some(record=>!first(record,['GUID','MASTERID']))))throw new Error('Logistics collection contains a voucher without a stable source ID; original data retained for review.');
            if(dataset.field_name==='logisticsDocumentsXml'&&records.some(record=>!TALLY_LOGISTICS_VOUCHER_TYPES.includes(String(first(record,['VOUCHERTYPENAME'])||'').trim())))throw new Error('Logistics collection contains an unsupported voucher type; retained for review.');
            if(dataset.field_name==='salesDocumentsXml'){quotationCount+=records.filter(r=>tallySalesDocumentKind(r)==='quotations').length;enquiryCount+=records.filter(r=>tallySalesDocumentKind(r)==='enquiries').length;}
            if(['salesOrdersXml','purchaseOrdersXml'].includes(dataset.field_name)) {
              const expected=dataset.field_name==='salesOrdersXml'?'Sales Order':'Purchase Order';
              if(records.length!==collected.length||records.some(record=>!first(record,['GUID','MASTERID'])))throw new Error(`${expected} collection contains a voucher without a stable source ID; original data retained for review.`);
              if(records.some(record=>String(first(record,['VOUCHERTYPENAME'])||record['@_VCHTYPE']||'').trim()!==expected))throw new Error(`Tally returned a non-${expected} voucher in the order collection.`);
            }
            }
            if(dataset.field_name==='salesDocumentsXml')summary.salesDocuments={quotations:quotationCount+(checkpoint?summary.salesDocuments?.quotations||0:0),enquiries:enquiryCount+(checkpoint?summary.salesDocuments?.enquiries||0:0)};
            if(['salesOrdersXml','purchaseOrdersXml'].includes(dataset.field_name)){summary.orderDocuments ||= {salesOrders:0,purchaseOrders:0};const key=dataset.field_name==='salesOrdersXml'?'salesOrders':'purchaseOrders';summary.orderDocuments[key]=payloadCount+(checkpoint?summary.orderDocuments[key]||0:0);}
            summary.vouchers+=payloadCount;imported=payloadCount;
            state=payloadCount?'imported':'received_empty';
          }
        }catch(failure){error=failure.message;state='failed';}
        const payloads=await tx`SELECT id,company_id,session_id,run_id,dataset,content_hash,received_at FROM tally_raw_payloads WHERE session_id=${sessionId} AND dataset=${dataset.field_name} ORDER BY received_at,id`;
        for(const payload of payloads) {
          if(window&&payload.content_hash===contentHash){payload.records=window.records;payload.seen=tag==='VOUCHER'?seen:new Map(savedSeen);payload.recordOffset=checkpoint?.processed??0;payload.businessOffset=checkpoint?.businessProcessed??0;}
          else if(streamed&&payload.content_hash===contentHash){payload.readChunks=readChunks;payload.validated=true;}
          else payload.content=payload.content_hash===contentHash?dataset.content:(await tx`SELECT content FROM tally_raw_payloads WHERE id=${payload.id}`)[0].content;
          const indexed=await replayVisibilityPayload(tx,payload);
          businessProcessed+=indexed.businessRecords||0;
          // Full-document syntax/hash validation already completed. Count large
          // generic voucher collections during replay, avoiding a second parse.
          if(streamed&&dataset.field_name==='vouchersXml'&&!indexed.error){payloadCount=indexed.sourceRecords||0;imported=payloadCount;state=payloadCount?'imported':'received_empty';}
          if(indexed.error){state='failed';error=indexed.error;}
          else if(indexed.quarantined) { quarantined+=indexed.quarantined;imported=Math.max(0,payloadCount-indexed.quarantined);state='partial'; }
          else if(['companiesXml','stockGroupsXml','stockCategoriesXml','unitsXml','godownsXml','priceLevelsXml','costCentresXml','voucherTypesXml'].includes(dataset.field_name)) {
            payloadCount=indexed.entityRows||0;imported=payloadCount;state=payloadCount?'imported':'received_empty';
          }
        }
        if(window){
          const previous=summary.datasets[dataset.field_name];
          payloadCount+=previous?.payloadCount||0;imported+=previous?.imported||0;quarantined+=previous?.quarantined||0;
          if(!window.complete&&!error){
            if(!window.cursor||!window.records.length)throw new Error('Retained source did not advance its record checkpoint.');
            state='partial';
            summary.datasets[dataset.field_name]={checkpoint:{version:1,...window.cursor,sourceHash,processed:(checkpoint?.processed??0)+window.records.length,businessProcessed,seen:[...seen],normalized:[...normalized]}};
          }else{delete summary.datasets[dataset.field_name]?.checkpoint;if(!error&&quarantined)state='partial';}
        }
        await tx`INSERT INTO tally_run_datasets(company_id,session_id,dataset,status,payload_count,imported_count,quarantined_count,error,processed_at)
          VALUES(${company.id},${sessionId},${dataset.field_name},${state},${payloadCount},${imported},${quarantined},${error},clock_timestamp())
          ON CONFLICT(session_id,dataset) DO UPDATE SET status=EXCLUDED.status,payload_count=EXCLUDED.payload_count,imported_count=EXCLUDED.imported_count,quarantined_count=EXCLUDED.quarantined_count,error=EXCLUDED.error,processed_at=clock_timestamp()`;
        summary.datasets[dataset.field_name]={...summary.datasets[dataset.field_name],status:state,payloadCount,imported,quarantined,error};summary.quarantined+=quarantined;
        dataset.content=null;
      }
      if(stepwise){
        const receipts=await tx`SELECT dataset,status,payload_count,imported_count,quarantined_count,error FROM tally_run_datasets WHERE session_id=${sessionId}`;
        summary=summarizeDatasetReceipts(summary,receipts);
        summary.warnings=(await tx`SELECT count(*)::integer AS n FROM tally_import_warnings WHERE session_id=${sessionId}`)[0].n;
        const saved=new Set(receipts.map(row=>row.dataset));
        if(datasets.some(row=>!saved.has(row.field_name)||summary.datasets[row.field_name]?.checkpoint)){
          summary.status='indexing';
          await tx`UPDATE tally_upload_sessions SET status='receiving',completed_at=NULL,import_summary=${tx.json(summary)} WHERE id=${sessionId}`;
          if(session.sync_job_id)await tx`UPDATE tally_sync_jobs SET status='running',message='Indexing retained XML',record_count=${summary.customers+summary.items+summary.groups+summary.vouchers},last_progress_at=clock_timestamp(),completed_at=NULL WHERE id=${session.sync_job_id}`;
          if(identityRecorded)await audit(tx,sessionId,'COMPANY_IDENTITY_RECORDED',{companyId:company.id,companyGuid:session.company_guid});
          await audit(tx,sessionId,'DATASET_INDEXED',{datasets:selected.map(row=>row.field_name),completedDatasets:receipts.filter(row=>!summary.datasets[row.dataset]?.checkpoint).length,totalDatasets:datasets.length,processedRecords:selected.map(row=>summary.datasets[row.field_name]?.checkpoint?.processed??null)});
          return summary;
        }
      }
      for(const required of requiredDatasets)if(!summary.datasets[required])summary.datasets[required]={status:'failed',error:'Required dataset has not arrived.'};
      const failures=Object.values(summary.datasets).filter(item=>item.status==='failed');
      summary.status=failures.length?'failed':summary.quarantined?'partial':'stored';
      const orderNote=summary.orderDocuments?` ${summary.orderDocuments.salesOrders} Sales Orders and ${summary.orderDocuments.purchaseOrders} Purchase Orders.`:'';
      const message=failures.length?failures.map(item=>item.error).join('; ').slice(0,1000):`Imported ${summary.customers} ledgers, ${summary.items} items, ${summary.groups} groups; ${summary.vouchers} structured vouchers.${orderNote} ${summary.quarantined} quarantined.`;
      await tx`UPDATE tally_upload_sessions SET status=${failures.length?'failed':'stored'},completed_at=clock_timestamp(),import_summary=${tx.json(summary)} WHERE id=${sessionId}`;
      if(session.sync_job_id)await tx`UPDATE tally_sync_jobs SET status=${summary.status},message=${message},record_count=${summary.customers+summary.items+summary.groups+summary.vouchers},last_progress_at=clock_timestamp(),completed_at=clock_timestamp() WHERE id=${session.sync_job_id}`;
      if(!failures.length)await tx`UPDATE tally_connectors SET last_seen_at=clock_timestamp(),last_sync_at=clock_timestamp() WHERE id=${session.connector_id}`;
      if(session.read_request_ids?.length){
        const requests=await tx`SELECT id,entity_kind FROM tally_read_requests WHERE id IN (SELECT jsonb_array_elements_text(${JSON.stringify(session.read_request_ids)}::text::jsonb)::uuid) AND company_id=${company.id} AND connector_id=${session.connector_id} AND status='REQUESTED' FOR UPDATE`;
        for(const request of requests){
          const dataset={customers:'ledgersXml',vendors:'ledgersXml',items:'stockXml',sales_order:'salesOrdersXml',purchase_order:'purchaseOrdersXml'}[request.entity_kind];
          const receipt=dataset?summary.datasets[dataset]:null;
          const complete=summary.status==='stored'&&(!dataset||receipt&&['imported','received_empty'].includes(receipt.status)&&receipt.quarantined===0);
          const state=complete?'INDEXED':'FAILED',errorCode=complete?null:dataset&&!receipt?'REQUESTED_DATASET_NOT_DELIVERED':'IMPORT_INCOMPLETE';
          await tx`UPDATE tally_read_requests SET status=${state},last_session_id=${sessionId},completed_at=now(),error_code=${errorCode} WHERE id=${request.id}`;
          await tx`INSERT INTO audit_logs(entity,record_id,action,new_value,reason) VALUES('TALLY_READ_REQUEST',${request.id},${state},${JSON.stringify({sessionId,status:state,errorCode})},'Authenticated connector delivered the requested company read; indexing outcome recorded.')`;
        }
      }
      if(identityRecorded)await audit(tx,sessionId,'COMPANY_IDENTITY_RECORDED',{companyId:company.id,companyGuid:session.company_guid});
      await audit(tx,sessionId,failures.length?'IMPORT_FAILED':'IMPORT_COMPLETED',{...summary,datasets:summary.datasets});
      if(summary.quarantined)await audit(tx,sessionId,'RECORDS_QUARANTINED',{count:summary.quarantined});
      return summary;
    });
  } catch(error) {
    if(error.code!=='SOURCE_VERIFICATION_REJECTED')await markFinalizeFailed(db,sessionId,error);
    throw error;
  }
}

export async function markFinalizeFailed(db,sessionId,error) {
  await db.sql.begin(async tx=>{
    const message=error.code?`Finalize failed (${error.code}); raw upload retained.`:String(error.message).slice(0,1000);
    await tx`UPDATE tally_upload_sessions SET status='failed',completed_at=now() WHERE id=${sessionId}`;
    await tx`UPDATE tally_sync_jobs SET status='failed',message=${message},completed_at=now() WHERE id=(SELECT sync_job_id FROM tally_upload_sessions WHERE id=${sessionId})`;
    const requests=await tx`UPDATE tally_read_requests r SET status='FAILED',completed_at=now(),last_session_id=${sessionId},error_code='FINALIZE_FAILED'
      FROM tally_upload_sessions s,tally_companies c WHERE s.id=${sessionId} AND c.name=s.company_name AND r.id=ANY(s.read_request_ids) AND r.company_id=c.id AND r.connector_id=s.connector_id AND r.status='REQUESTED' RETURNING r.id`;
    for(const request of requests)await tx`INSERT INTO audit_logs(entity,record_id,action,new_value,reason) VALUES('TALLY_READ_REQUEST',${request.id},'FAILED',${JSON.stringify({sessionId,errorCode:'FINALIZE_FAILED'})},'Requested source read could not be indexed; retained upload requires review.')`;
    await audit(tx,sessionId,'FINALIZE_FAILED',{message});
  });
}

export async function markStalledRuns(sql,timeoutMinutes=30) {
  return sql.begin(async tx=>{
    const stalled=await tx`UPDATE tally_sync_jobs SET status='stalled',completed_at=now(),message='No upload or progress received within the configured timeout. Raw data retained for replay.'
      WHERE status='running' AND last_progress_at < now()-(${timeoutMinutes}::integer * interval '1 minute') RETURNING id`;
    for(const job of stalled)await audit(tx,job.id,'SYNC_STALLED',{timeoutMinutes});
    return stalled.length;
  });
}
