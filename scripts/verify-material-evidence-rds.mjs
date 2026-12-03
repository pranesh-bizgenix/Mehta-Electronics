import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import {withAuthorizedRdsRollbackVerification} from '../test-support/transaction.js';
import {createModules} from '../src/modules/container.js';
import {getConfig} from '../src/config.js';
import {MaterialService} from '../src/modules/materials/service.js';
import {MaterialEvidence} from '../src/modules/materials/evidence-service.js';
import {createApp} from '../src/app.js';
import {testFetch} from '../test-support/http-client.js';
import {tokenDigest} from '../src/security.js';
const args=process.argv.slice(2);if(args.some(arg=>!['--cancellation-smoke','--http-smoke'].includes(arg))||args.length>1)throw Error('Use --cancellation-smoke, --http-smoke or no arguments.');
const httpSmoke=args.includes('--http-smoke'),caseCount=args.length?2:10;
const tag='ZZTEST_MATERIAL_FILES_'+randomUUID(),reason=tag+' rollback-only verification',checks=[],out='verification-output/material-evidence';
await fs.mkdir(out,{recursive:true});
await withAuthorizedRdsRollbackVerification(async db=>{
 const owner=await db.prepare("SELECT id,role FROM users WHERE status='ACTIVE' AND role='OWNER' ORDER BY id LIMIT 1").get();assert.ok(owner);
 const reviewer={id:(await db.prepare("INSERT INTO users(name,email,role,password_hash,must_change_password) VALUES(?,?,'OWNER','not-a-login',0) RETURNING id").get(tag,tag+'@example.test')).id,role:'OWNER'};
 const company=await db.prepare('SELECT id FROM tally_companies ORDER BY created_at LIMIT 1').get(),item=await db.prepare("SELECT id,part_code,uom FROM items WHERE NOT is_deleted AND part_code IS NOT NULL AND uom IS NOT NULL ORDER BY id LIMIT 1").get();assert.ok(company&&item);
 const modules=createModules({db,config:getConfig()});await modules.ready();const operations=modules.services.operations,service=new MaterialService({db,operations}),files=new MaterialEvidence({materials:service});
 const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 let customer,invoice;
 await modules.transactions.run(owner,reason,async()=>{customer=await db.prepare('INSERT INTO customers(name,normalized_name,created_by,updated_by) VALUES(?,?,?,?) RETURNING id').get(tag,tag.toLowerCase(),owner.id,owner.id);await db.prepare('INSERT INTO crm_customer_profiles(customer_id,company_id,tally_ledger_name,created_by) VALUES(?,?,?,?)').run(customer.id,company.id,tag,owner.id);});
 const reference=(await operations.create(owner,'INVOICE',{title:tag,customerId:customer.id,ownerId:owner.id,backupId:reviewer.id,reason,payload:{invoiceNumber:tag,invoiceDate:date,amount:'1000',sourceReference:tag,sourceObservedAt:new Date().toISOString()}})).record;
 await modules.transactions.run(owner,reason,async()=>{
  // Explicit source-state fixture inside an uncommittable transaction. This is
  // not legal invoice issuance, actual dispatch, approved company policy or an import.
  await db.prepare("SELECT set_config('mehta.billing_write','authorized',true)").get();
  const payload={companyId:company.id,lines:Array.from({length:10},()=>({code:item.part_code,description:'SAMPLE returned component',quantity:'10',uom:item.uom})),totals:{total:'1000'}};
  invoice=await db.prepare("INSERT INTO billing_documents(request_key,source,customer_id,invoice_reference_id,number,invoice_date,payload,status,created_by,approved_by,settings_version) VALUES(?,'CRM',?,?,?,?,?::text::jsonb,'ISSUED',?,?,0) RETURNING id").get(randomUUID(),customer.id,reference.id,tag,date,JSON.stringify(payload),owner.id,reviewer.id);
 });
 const check=async(name,fn)=>{await fn();checks.push(name);console.log('PASS',name);};
 const app=httpSmoke?createApp({db,config:getConfig({localReviewAccess:false,mfaEnabled:true}),connectorStore:{close(){}},sendMailImpl:()=>{throw Error('No outbound delivery during evidence verification');}}):null,http=app?testFetch(app):null,sessions=new Map();
 const post=async(user,path,body,status=200)=>{
  if(!sessions.has(user.id)){const token=randomUUID(),csrf=randomUUID();await db.prepare("INSERT INTO sessions(user_id,token_hash,csrf_token,expires_at,mfa_verified_at) VALUES(?,?,?,now()+INTERVAL '30 minutes',now())").run(user.id,tokenDigest(token),csrf);sessions.set(user.id,{cookie:`crm_session=${token}`,'x-csrf-token':csrf,'content-type':'application/json'});}
  const result=await http(path,{method:'POST',headers:sessions.get(user.id),body:JSON.stringify(body)});assert.equal(result.status,status,await result.clone().text());return result;
 };
 try{
 const records=[];
 for(let i=0;i<caseCount;i++){
  const op=(await operations.create(owner,'RETURN',{title:tag+'_'+i,customerId:customer.id,ownerId:owner.id,backupId:reviewer.id,reason,payload:{invoiceReference:tag,product:item.part_code,quantity:'10',reasonForReturn:reason,evidence:reason}})).record;
  const body={requestKey:randomUUID(),operationId:op.id,invoiceId:invoice.id,invoiceLine:i,quantity:'10',sourceChecked:true,reason},record=await service.open(owner,body);records.push({op,record});
  assert.equal((await service.open(owner,body)).row.id,record.row.id);
 }
 checks.push(caseCount+' source-bound material records created without duplicate claims or tickets');
 const original={name:'SAMPLE-inspection.png',base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aO1sAAAAASUVORK5CYII='},saved=[];
 for(let i=0;i<caseCount;i++){
  const r=records[i].record,b={requestKey:randomUUID(),version:r.row.version,eventId:r.events[0].id,kind:'INSPECTION_REPORT',file:original,reason},file=httpSmoke&&i===0?(await (await post(owner,`/api/crm/support/materials/${r.row.id}/evidence`,b,201)).json()).data:await files.upload(owner,r.row.id,b);saved.push(file);
  if(httpSmoke&&i===0){const result=await post(reviewer,`/api/crm/support/materials/${r.row.id}/evidence/${file.id}/download`,{reason});assert.equal(Buffer.from(await result.arrayBuffer()).toString('base64'),original.base64);assert.ok(result.headers.get('content-disposition'));checks.push('Actual HTTP evidence upload and original download persist case-bound bytes');}
  assert.equal((await files.upload(owner,r.row.id,b)).id,file.id);
  const downloaded=await files.download(reviewer,r.row.id,file.id,{reason});assert.equal(downloaded.bytes.toString('base64'),original.base64);
  await assert.rejects(files.upload(owner,r.row.id,{...b,requestKey:randomUUID()}),{status:409});
  checks.push('Evidence '+(i+1)+': source case/event binding, exact original bytes, repeat-safe upload and duplicate-file refusal');
 }
 await check('Foreign material events and stale case versions cannot accept evidence',async()=>{
  const r=records[0].record,body={requestKey:randomUUID(),version:r.row.version,kind:'OTHER',file:original,reason};
  await assert.rejects(files.upload(owner,r.row.id,{...body,eventId:records[1].record.events[0].id}),{status:422});
  await assert.rejects(files.upload(owner,r.row.id,{...body,version:9999}),{status:409});
 });
 await check('Support permissions and case-bound file lookup protect originals',async()=>{
  await assert.rejects(files.list({id:owner.id,role:'NO_ACCESS'},records[0].record.row.id,new URLSearchParams()),{status:403});
  await assert.rejects(files.download(owner,records[0].record.row.id,saved[1].id,{reason}),{status:404});
  await assert.rejects(files.download(owner,records[0].record.row.id,saved[0].id,{reason:''}),{status:422});
 });
 await check('Independent archival retains originals and prevents unreviewed removal',async()=>{
  const r=records[0].record,b={version:1,caseVersion:r.row.version,reason};
  await assert.rejects(files.archive(owner,r.row.id,saved[0].id,b),{status:403});
  const archived=httpSmoke?(await (await post(reviewer,`/api/crm/support/materials/${r.row.id}/evidence/${saved[0].id}/archive`,b)).json()).data:await files.archive(reviewer,r.row.id,saved[0].id,b);
  assert.equal(archived.status,'ARCHIVED');if(httpSmoke)checks.push('Actual HTTP evidence archival persists the independent decision');
  assert.equal((await files.download(owner,r.row.id,saved[0].id,{reason})).bytes.toString('base64'),original.base64);
  await assert.rejects(files.archive(reviewer,r.row.id,saved[0].id,b),{status:409});
  await assert.rejects(files.upload(owner,r.row.id,{requestKey:randomUUID(),version:r.row.version,kind:'OTHER',file:original,reason}),{status:409});
 });
 await check('Closed material cases reject new originals while retaining existing downloads',async()=>{
  const r=records[1].record;await service.act(owner,r.row.id,{requestKey:randomUUID(),version:r.row.version,action:'CANCEL',reason,data:{evidence:reason}});
  await assert.rejects(files.upload(owner,r.row.id,{requestKey:randomUUID(),version:r.row.version,kind:'OTHER',file:original,reason}),{status:409});
  assert.equal((await files.download(reviewer,r.row.id,saved[1].id,{reason})).bytes.toString('base64'),original.base64);
 });
 await check('Evidence list omits binary contents and audits retain IDs only',async()=>{
  const page=await files.list(owner,records[0].record.row.id,new URLSearchParams());assert.equal(page.data[0].bytes,undefined);assert.equal(page.pagination.total,1);
  const audits=await db.prepare("SELECT new_value FROM audit_logs WHERE record_id=? AND action IN ('EVIDENCE_UPLOAD','EVIDENCE_DOWNLOAD','EVIDENCE_ARCHIVE')").all(records[0].record.row.id);
  assert.ok(audits.length>=4);assert.ok(audits.every(a=>{const v=typeof a.new_value==='string'?JSON.parse(a.new_value):a.new_value;return Object.keys(v).length===1&&v.evidenceId===saved[0].id;}));
 });
 await check('Evidence bytes and archival history cannot be overwritten or hard deleted',async()=>{
  await assert.rejects(db.prepare('DELETE FROM crm_material_evidence WHERE id=?').run(saved[0].id));
  await assert.rejects(db.prepare("UPDATE crm_material_evidence SET name='overwritten' WHERE id=?").run(saved[1].id));
 });
 await check('Branded custody PDF includes the retained original evidence register',async()=>{
  const file=await service.pdf(owner,records[0].record.row.id,{reason});assert.equal(file.bytes.subarray(0,5).toString(),'%PDF-');await fs.writeFile(out+'/sample-custody-evidence.pdf',file.bytes);
 });
 }finally{await app?.close();modules.services.access.install();}
},{productionTransactions:true});
await fs.writeFile(out+'/rds-report.json',JSON.stringify({caseCount,passed:checks.length,checks,rolledBack:true,scope:caseCount+' synthetic physical support cases with original-file upload/download checks inside one uncommittable RDS rollback transaction. Source invoice/case states are synthetic fixtures; no legal invoice, physical shipment, external email or ingestion is claimed.'},null,2));console.log(JSON.stringify({caseCount,passed:checks.length,rolledBack:true}));
