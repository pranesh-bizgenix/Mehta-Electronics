import {hasPermission} from './rbac.js';
import {readCompany,pagination} from './tally-read-service.js';
import {tallyFreshness} from './tally-freshness.js';
import {TALLY_LOGISTICS_VOUCHER_TYPES} from '../public/tally-entity-descriptors.js';

export const logisticsVoucherTypes=TALLY_LOGISTICS_VOUCHER_TYPES;
// Source families are for read-only display, not a posting/approval mapping.
export function logisticsSourceFamilies(types){
 const parents=new Map(),families=new Map(logisticsVoucherTypes.map(name=>[name,name]));
 for(const row of types){const values=parents.get(row.name)||new Set();values.add(row.parent_name);parents.set(row.name,values);}
 for(const name of parents.keys()){
  let current=name;const seen=new Set();
  while(!seen.has(current)&&seen.size<32){
   if(logisticsVoucherTypes.includes(current)){families.set(name,current);break;}
   seen.add(current);const values=parents.get(current);if(values?.size!==1)break;
   current=[...values][0];if(typeof current!=='string'||!current)break;
  }
 }
 return families;
}
const scalar=value=>value==null?null:typeof value==='object'?scalar(value['#text']):String(value).trim()||null;
const array=value=>value==null?[]:Array.isArray(value)?value:[value];
const fail=(status,message)=>Object.assign(new Error(message),{status});
function authorize(user){
 if(!hasPermission(user,'logistics.read')||!hasPermission(user,'logistics.orders.read'))throw fail(403,'All-order logistics access is required. Store staff use assigned CRM orders.');
}
// Explicit operational whitelist: never return raw XML, rates, amounts, costs or ledger entries.
export function logisticsDocument(row){
 const raw=row.raw_record||{},field=name=>scalar(raw[name]),stored=name=>scalar(row.summary_fields?.[`/stored/${name}`]);
 const lines=[];
 for(const collection of ['ALLINVENTORYENTRIES.LIST','INVENTORYENTRIES.LIST','INVENTORYENTRIESIN.LIST','INVENTORYENTRIESOUT.LIST']){
  // Some exports repeat the all-inventory collection under its legacy alias.
  if(collection==='INVENTORYENTRIES.LIST'&&raw['ALLINVENTORYENTRIES.LIST'])continue;
  for(const item of array(raw[collection]))lines.push({position:lines.length+1,collection,item:scalar(item.STOCKITEMNAME),actualQuantity:scalar(item.ACTUALQTY),billedQuantity:scalar(item.BILLEDQTY),
   allocations:array(item['BATCHALLOCATIONS.LIST']).map(batch=>({godown:scalar(batch.GODOWNNAME),destinationGodown:scalar(batch.DESTINATIONGODOWNNAME),batch:scalar(batch.BATCHNAME),actualQuantity:scalar(batch.ACTUALQTY),billedQuantity:scalar(batch.BILLEDQTY),trackingNumber:scalar(batch.TRACKINGNUMBER),orderNumber:scalar(batch.ORDERNO)}))});
 }
 return {id:row.record_key,number:stored('voucher_number')||field('VOUCHERNUMBER'),type:stored('voucher_type')||field('VOUCHERTYPENAME'),date:stored('date')||field('DATE'),party:stored('party_name')||field('PARTYLEDGERNAME')||field('PARTYNAME'),status:stored('voucher_status'),reference:field('REFERENCE'),
  dispatch:{shippedBy:field('BASICSHIPPEDBY'),documentNumber:field('BASICSHIPDOCUMENTNO'),vesselOrVehicle:field('BASICSHIPVESSELNO')},observedAt:row.observed_at,lines,linesAvailable:Boolean(row.raw_record)};
}
// Location details use an operational whitelist, never the unrestricted XML.
export function logisticsGodown(row){
 const raw=row.raw_record||{},field=name=>scalar(raw[name]);
 const address=array(raw['ADDRESS.LIST']).flatMap(line=>array(line.ADDRESS)).map(scalar).filter(Boolean);
 return {id:row.record_key,name:row.name,parent:scalar(row.summary_fields?.['/stored/parent_name'])||field('PARENT'),observedAt:row.observed_at,
  ...(row.raw_record?{guid:field('GUID'),masterId:field('MASTERID'),address:address.length?address:field('ADDRESS')?[field('ADDRESS')]:[],
   state:field('STATENAME'),country:field('COUNTRYNAME'),pincode:field('PINCODE'),external:field('ISEXTERNAL'),detailsAvailable:true}:{})};
}
export async function readTallyLogistics(db,url,user,key=null){
 authorize(user);
 const company=await readCompany(db,url),{page,pageSize}=pagination(url);
 const kind=url.searchParams.get('kind')||'documents',type=url.searchParams.get('type')||'',search=(url.searchParams.get('search')||'').trim();
 if(!['documents','godowns'].includes(kind)||search.length>200)throw fail(422,'Choose a supported logistics view/type and search at most 200 characters.');
 const nativeTypes=kind==='documents'?await db.prepare("SELECT name,parent_name FROM tally_visibility_current_cache WHERE company_id=? AND entity='voucher_types'").all(company.id):[];
 const families=logisticsSourceFamilies(nativeTypes),supported=[...families.keys()];
 if(type&&!supported.includes(type))throw fail(422,'Choose an imported logistics source type.');
 const args=[company.id],where=["c.company_id=?",kind==='godowns'?"c.entity='godowns'":"c.entity='vouchers'"];
 if(kind==='documents'){
  where.push(`c.summary_fields->>'/stored/voucher_type' IN (${supported.map(()=>'?').join(',')})`);args.push(...supported);
  if(type){where.push("c.summary_fields->>'/stored/voucher_type'=?");args.push(type);}
 }
 if(key){where.push('c.record_key=?');args.push(key);}
 if(search){where.push("(strpos(lower(c.name),lower(?))>0 OR strpos(lower(COALESCE(c.summary_fields->>'/stored/party_name','')),lower(?))>0 OR strpos(lower(COALESCE(c.summary_fields->>'/stored/voucher_number','')),lower(?))>0)");args.push(search,search,search);}
 const predicate=where.join(' AND '),freshness=await tallyFreshness(db,company.id,kind==='godowns'?['godownsXml']:['logisticsDocumentsXml','vouchersXml']);
 const total=(await db.prepare(`SELECT count(*) AS n FROM tally_visibility_current_cache c WHERE ${predicate}`).get(...args)).n;
 const rows=await db.prepare(`SELECT c.record_key,c.name,c.summary_fields,c.observed_at,${key?'r.raw_record':'NULL AS raw_record'} FROM tally_visibility_current_cache c ${key?'LEFT JOIN tally_visibility_records r ON r.id=c.record_id AND r.company_id=c.company_id AND r.entity=c.entity':''} WHERE ${predicate} ORDER BY c.observed_at DESC,c.record_key LIMIT ? OFFSET ?`).all(...args,pageSize,(page-1)*pageSize);
 if(key&&!rows.length)throw fail(404,'Logistics document not found in the selected company.');
 const data=rows.map(row=>{if(kind==='godowns')return logisticsGodown(row);const document=logisticsDocument(row);return {...document,sourceFamily:families.get(document.type)||null};});
 return {company,readOnly:true,types:supported,freshness,data:key?data[0]:data,pagination:{page,pageSize,total,pages:Math.ceil(total/pageSize)},note:'Tally source records only. Godown masters and voucher movements do not establish current stock by location, CRM GRN approval, delivery proof or staff assignments. Custom source families follow imported Tally parents for display only; operational postings still require the existing confirmed mappings.'};
}
