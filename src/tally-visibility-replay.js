import {TALLY_LOGISTICS_VOUCHER_TYPES} from '../public/tally-entity-descriptors.js';
import crypto from 'node:crypto';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { collectionBatchesAsync, prepareMasterRecords, scalar, cleanXml, isStructuredVoucher } from './tally-import.js';
import { tallySalesDocumentKind, tallyVoucherMetadata } from './tally-sales-documents.js';
import {chunkedCollectionBatches,retainedDatasetChunks,validateChunkedCollection,TALLY_COLLECTION_TAGS} from './tally-collection-stream.js';
import {parseChunkArchiveManifest} from './tally-chunk-archive.js';
import {tallyFlatFields} from './tally-flat-fields.js';

const entityTags = {COMPANY:'companies',GROUP:'groups',LEDGER:'ledgers',STOCKITEM:'items',STOCKGROUP:'stock_groups',STOCKCATEGORY:'categories',UNIT:'units',GODOWN:'godowns',PRICELEVEL:'price_levels',COSTCENTRE:'cost_centres',VOUCHER:'vouchers',VOUCHERTYPE:'voucher_types'};
const array = v => v == null ? [] : Array.isArray(v) ? v : [v];
const parser = new XMLParser({ignoreAttributes:false,parseTagValue:false,parseAttributeValue:false,trimValues:false,alwaysCreateTextNode:true});
const keyHash = text => crypto.createHash('sha256').update(text).digest('hex');

// Native exports can include <VOUCHER>0</VOUCHER> record-count metadata.
// It is not a voucher and must not create a false logistics quarantine entry.
export const isTallyVoucherCount = raw => raw && typeof raw==='object' && !Array.isArray(raw)
  && Object.keys(raw).every(key=>key==='#text'||key==='@_TYPE')
  && /^\d+$/.test(String(raw['#text']??'').trim());

export async function indexCompanyMetadata(sql,companyId,sessionId,at) {
  // These are stored metadata columns, not fabricated company XML.
  return sql`INSERT INTO tally_visibility_records(id,company_id,entity,record_key,session_id,name,raw_record,fields,content_hash,observed_at)
    SELECT md5('companies' || c.id::text || ${sessionId} || md5(to_jsonb(c)::text)),c.id,'companies',c.id::text,${sessionId},c.name,'{}'::jsonb,
      tally_flatten_fields(to_jsonb(c),'/stored'),md5(to_jsonb(c)::text),${at}
    FROM tally_companies c WHERE c.id=${companyId} ON CONFLICT DO NOTHING RETURNING id`;
}

// Bound each network write; retain the same source fields, hashes and row IDs.
export function* visibilityBatches(records,payload,{maxRows=100,maxBytes=2*1024*1024}={}) {
  let batch=[],bytes=0;
  for(const row of records){
    const item={entity:row.entity,key:row.key,name:row.name,parent:row.parent||null,raw:row.raw,
      stored:{...row.stored,raw_record:undefined,session_id:payload.session_id,company_id:payload.company_id}};
    const {raw_record,fetched_at,...storedFields}=item.stored;
    item.fields={...tallyFlatFields(storedFields,'/stored'),...tallyFlatFields(row.raw,'/xml')};
    const size=Buffer.byteLength(JSON.stringify(item));
    if(batch.length&&(batch.length>=maxRows||bytes+size>maxBytes)){yield batch;batch=[];bytes=0;}
    batch.push(item);bytes+=size;
  }
  if(batch.length)yield batch;
}

async function indexVisibilityRecords(sql,payload,records) {
  let indexed=0;
  for(const batch of visibilityBatches(records,payload)) {
    const inserted=await sql`INSERT INTO tally_visibility_records(id,company_id,entity,record_key,session_id,payload_id,name,parent_name,raw_record,fields,content_hash,observed_at)
      SELECT md5((r->>'entity') || (r->>'key') || ${payload.session_id}::text || md5((r->'raw')::text)),
        ${payload.company_id}::uuid,r->>'entity',r->>'key',${payload.session_id}::uuid,${payload.id}::uuid,r->>'name',r->>'parent',r->'raw',
        r->'fields',md5((r->'raw')::text),${payload.received_at}::timestamptz
      FROM jsonb_array_elements(${sql.json(batch)}::jsonb) AS r
      ON CONFLICT DO NOTHING RETURNING id`;
    indexed+=inserted.length;
  }
  return indexed;
}

/** Replays immutable payloads into the additive index ONLY; no source-table writes. */
export async function replayVisibilityPayload(sql,payload) {
  async function* suppliedRecords(){for(let at=0;at<payload.records.length;at+=100)yield payload.records.slice(at,at+100);}
  if(['vouchersXml','salesDocumentsXml','salesOrdersXml','purchaseOrdersXml','logisticsDocumentsXml'].includes(payload.dataset)){
    const iterator=payload.records?suppliedRecords():payload.readChunks?chunkedCollectionBatches(payload.readChunks,'VOUCHER',{validated:payload.validated}):collectionBatchesAsync(payload.content,'VOUCHER'),seen=payload.seen??new Map();let next;
    try{next=await iterator.next();}catch(error){return {payloadId:payload.id,indexed:0,error:error.message};}
    let indexed=0,quarantined=0,entityRows=0,index=payload.businessOffset??0,sourceRecords=0,processedRecords=0;
    while(!next.done){
      const records=[];
      for(const raw of next.value){
        processedRecords++;
        if(isTallyVoucherCount(raw))continue;
        if(isStructuredVoucher(raw))sourceRecords++;
        const position=index++;
        const invalid=payload.dataset==='logisticsDocumentsXml'&&(!scalar(raw.GUID)&&!scalar(raw.MASTERID)||!TALLY_LOGISTICS_VOUCHER_TYPES.includes(scalar(raw.VOUCHERTYPENAME)))
          ?'Logistics voucher has no stable source ID or an unsupported type; retained for review.'
          :tallySalesDocumentKind(raw)&&!scalar(raw.GUID)&&!scalar(raw.MASTERID)?'Quotation/enquiry has no stable Tally GUID or Master ID; original retained for review.':null;
        if(invalid){quarantined++;await sql`INSERT INTO tally_import_quarantine(id,company_id,session_id,dataset,record_index,reason,raw_record)
          VALUES(${crypto.randomUUID()},${payload.company_id},${payload.session_id},${payload.dataset},${position},${invalid},${sql.json(raw)}) ON CONFLICT(session_id,dataset,record_index) DO NOTHING`;continue;}
        const name=scalar(raw['@_NAME'])||scalar(raw.NAME)||scalar(raw.VOUCHERNUMBER)||scalar(raw.GUID)||scalar(raw.MASTERID);if(!name)continue;
        const identity=scalar(raw.GUID)||scalar(raw.MASTERID)||`${scalar(raw.VOUCHERTYPENAME)}\0${scalar(raw.DATE)}\0${name}`;
        const key=keyHash(`${payload.company_id}\0vouchers\0${identity}`),metadata=tallyVoucherMetadata(raw);
        records.push({entity:'vouchers',key,name,parent:scalar(raw.PARENT),raw,stored:{name,parent_name:scalar(raw.PARENT),...metadata}});
        const kind=tallySalesDocumentKind(raw);if(kind)records.push({entity:kind,key,name,parent:scalar(raw.VOUCHERTYPENAME),raw,stored:{name,parent_name:scalar(raw.VOUCHERTYPENAME),...metadata}});
      }
      for(const row of records){const identity=`${row.entity}:${row.key}`,count=seen.get(identity)||0;seen.set(identity,count+1);if(count)row.key+=`\u001fduplicate:${keyHash(JSON.stringify(row.raw))}:${count}`;}
      entityRows+=records.length;indexed+=await indexVisibilityRecords(sql,payload,records);
      await new Promise(resolve=>setImmediate(resolve));next=await iterator.next();
    }
    return {payloadId:payload.id,indexed,quarantined,entityRows,sourceRecords,processedRecords,businessRecords:index-(payload.businessOffset??0),error:null};
  }
  const definition={ledgersXml:['ledgers','LEDGER'],stockXml:['items','STOCKITEM'],groupsXml:['groups','GROUP']}[payload.dataset];
  if(definition){
    const [kind,tag]=definition,seen=payload.seen??new Map(),normalized=new Map();
    const iterator=payload.records?suppliedRecords():payload.readChunks?chunkedCollectionBatches(payload.readChunks,tag,{validated:payload.validated}):collectionBatchesAsync(payload.content,tag);
    let next;
    try{next=await iterator.next();}catch(error){return {payloadId:payload.id,indexed:0,error:error.message};}
    let indexed=0,offset=payload.recordOffset??0,entityRows=0;
    while(!next.done){
      const prepared=prepareMasterRecords(next.value,kind,payload.company_id,payload.session_id,{seen,normalized,offset,matchingWarnings:false});
      offset+=next.value.length;
      const records=prepared.good.map(({row})=>({entity:kind,key:row.id,name:row.name,parent:row.parent_name,raw:row.raw_record,stored:row}));
      entityRows+=records.length;
      for(const {raw,index} of prepared.bad)records.push({entity:'quarantined',key:`${payload.id}:${index}`,name:scalar(raw['@_NAME'])||`Quarantined row ${index}`,raw,stored:{dataset:payload.dataset,record_index:index}});
      indexed+=await indexVisibilityRecords(sql,payload,records);
      await new Promise(resolve=>setImmediate(resolve));
      next=await iterator.next();
    }
    return {payloadId:payload.id,indexed,quarantined:0,entityRows,processedRecords:offset-(payload.recordOffset??0),error:null};
  }
  const xml=cleanXml(payload.content);
  const validation = XMLValidator.validate(xml);
  if (validation !== true) return {payloadId:payload.id,indexed:0,error:'Malformed XML retained; field indexing skipped.'};
  const document = parser.parse(xml), records = [], invalid = [];
  let voucherIndex = 0;
  if(scalar(document.ENVELOPE?.BODY?.DATA?.LINEERROR)||scalar(document.ENVELOPE?.LINEERROR))return {payloadId:payload.id,indexed:0,error:'Tally returned LINEERROR; original payload retained.'};
  const sourceCompany=payload.dataset==='companiesXml' ? (await sql`SELECT id,name,tally_guid,created_at FROM tally_companies WHERE id=${payload.company_id}`)[0] : null;

  const walk=(value)=>{
    if(Array.isArray(value)) { value.forEach(walk); return; }
    if(!value || typeof value!=='object')return;
    for(const [tag,child] of Object.entries(value)) {
      const entity=entityTags[tag];
      if(entity && !definition)for(const raw of array(child)) {
        if(!raw || typeof raw!=='object')continue;
        if(entity==='vouchers') {
          if(isTallyVoucherCount(raw))continue;
          const index=voucherIndex++;
          if(payload.dataset==='logisticsDocumentsXml'&&(!scalar(raw.GUID)&&!scalar(raw.MASTERID)||!TALLY_LOGISTICS_VOUCHER_TYPES.includes(scalar(raw.VOUCHERTYPENAME)))){
            invalid.push({raw,index,reason:'Logistics voucher has no stable source ID or an unsupported type; retained for review.'});continue;
          }
          if(tallySalesDocumentKind(raw)&&!scalar(raw.GUID)&&!scalar(raw.MASTERID)) {
            invalid.push({raw,index,reason:'Quotation/enquiry has no stable Tally GUID or Master ID; original retained for review.'});continue;
          }
        }
        const name=scalar(raw['@_NAME']) || scalar(raw.NAME) || scalar(raw.VOUCHERNUMBER) || scalar(raw.GUID) || scalar(raw.MASTERID);
        if(!name)continue;
        const identity=scalar(raw.GUID) || scalar(raw.MASTERID) || (entity==='vouchers' ? `${scalar(raw.VOUCHERTYPENAME)}\0${scalar(raw.DATE)}\0${name}` : name);
        const sameCompany=entity==='companies' && sourceCompany && (sourceCompany.tally_guid
          ? scalar(raw.GUID)===sourceCompany.tally_guid : name===sourceCompany.name);
        records.push({entity,key:sameCompany?sourceCompany.id:keyHash(`${payload.company_id}\0${entity}\0${identity}`),name,parent:scalar(raw.PARENT),raw,
          stored:{...(sameCompany?sourceCompany:{}),...(entity==='vouchers'?tallyVoucherMetadata(raw):{}),name,parent_name:scalar(raw.PARENT)}});
        if(entity==='vouchers') {
          const kind=tallySalesDocumentKind(raw);
          if(kind)records.push({entity:kind,key:keyHash(`${payload.company_id}\0vouchers\0${identity}`),name,parent:scalar(raw.VOUCHERTYPENAME),raw,
            stored:{name,parent_name:scalar(raw.VOUCHERTYPENAME),...tallyVoucherMetadata(raw)}});
        }
      }
      if(!entity)walk(child);
    }
  };
  // This reduced control report omits stable ledger IDs. Indexing its named
  // rows as masters creates aliases alongside the full ledgersXml snapshot.
  // Keep every delivered control field in the existing report record below.
  if(payload.dataset!=='cashBankControlXml')walk(document);
  // Report payloads themselves are records too: every parsed field is indexed.
  // Voucher payloads are already indexed per source document. Flattening the complete
  // multi-megabyte envelope again duplicates every item and makes full imports unbounded.
  // Exact original XML remains in tally_raw_payloads.
  if(!definition&&!['vouchersXml','salesDocumentsXml','salesOrdersXml','purchaseOrdersXml','logisticsDocumentsXml'].includes(payload.dataset))records.push({entity:'reports',key:payload.dataset,name:payload.dataset,raw:document,stored:{name:payload.dataset,dataset:payload.dataset}});
  const seen=new Map();
  for(const row of records){const identity=`${row.entity}:${row.key}`,count=seen.get(identity)||0;seen.set(identity,count+1);if(count)row.key+=`\u001fduplicate:${keyHash(JSON.stringify(row.raw))}:${count}`;}
  let indexed=0;
  for(const row of invalid)await sql`INSERT INTO tally_import_quarantine(id,company_id,session_id,dataset,record_index,reason,raw_record)
    VALUES(${crypto.randomUUID()},${payload.company_id},${payload.session_id},${payload.dataset},${row.index},${row.reason},${sql.json(row.raw)}) ON CONFLICT(session_id,dataset,record_index) DO NOTHING`;
  indexed+=await indexVisibilityRecords(sql,payload,records);
  return {payloadId:payload.id,indexed,quarantined:invalid.length,entityRows:records.filter(row=>!['reports','quarantined'].includes(row.entity)).length,error:null};
}

export async function replayVisibility(db,{companyId,sessionId}={}) {
  const payloads = await db.prepare(`SELECT id,company_id,session_id,run_id,dataset,content_hash,received_at,octet_length(content) AS bytes,CASE WHEN octet_length(content)<=1024 THEN content ELSE NULL END AS manifest_content FROM tally_raw_payloads WHERE (?::uuid IS NULL OR company_id=?::uuid) AND (?::uuid IS NULL OR session_id=?::uuid)
    AND NOT EXISTS(SELECT 1 FROM tally_upload_sessions s WHERE s.id=tally_raw_payloads.session_id AND s.import_summary->'sourceVerification'->>'state'='REJECTED') ORDER BY received_at,id`).all(companyId||null,companyId||null,sessionId||null,sessionId||null);
  const results=[];
  // One payload per transaction: bounded work; retries are idempotent.
  for(const payload of payloads)results.push(await db.sql.begin(async tx=>{
    const tag=TALLY_COLLECTION_TAGS[payload.dataset];
    const manifest=parseChunkArchiveManifest(payload.manifest_content);
    if(manifest&&(manifest.sessionId!==payload.session_id||manifest.dataset!==payload.dataset))return {payloadId:payload.id,indexed:0,error:'Retained manifest scope mismatch; original data was not changed.'};
    if(tag&&(manifest||Number(payload.bytes)>32*1024*1024)){
      const [meta]=await tx`SELECT count(*)::integer AS chunks,min(sequence) AS first,max(sequence) AS last FROM tally_upload_chunks WHERE session_id=${payload.session_id} AND field_name=${payload.dataset}`;
      if(!meta.chunks||meta.first!==0||meta.last+1!==meta.chunks)return {payloadId:payload.id,indexed:0,error:'Retained chunks are unavailable for bounded replay; original payload remains preserved.'};
      const readChunks=()=>retainedDatasetChunks(tx,payload.session_id,payload.dataset,meta.last);
      const validation=await validateChunkedCollection(readChunks,tag);
      if(validation.contentHash!==(manifest?.sourceHash??payload.content_hash))return {payloadId:payload.id,indexed:0,error:'Retained chunk hash does not match this payload; original data was not changed.'};
      payload.readChunks=readChunks;payload.validated=true;
    }else payload.content=(await tx`SELECT content FROM tally_raw_payloads WHERE id=${payload.id}`)[0].content;
    await indexCompanyMetadata(tx,payload.company_id,payload.session_id,payload.received_at);
    return replayVisibilityPayload(tx,payload);
  }));
  return {payloads:results.length,indexed:results.reduce((sum,r)=>sum+r.indexed,0),errors:results.filter(r=>r.error).length,results};
}
