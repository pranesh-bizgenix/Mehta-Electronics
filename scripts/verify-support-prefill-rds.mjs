import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import {withAuthorizedRdsRollbackVerification} from '../test-support/transaction.js';
import {createModules} from '../src/modules/container.js';
import {getConfig} from '../src/config.js';
import {SupportIntakeService} from '../src/modules/support-intake/service.js';

const tag='ZZTEST_PREFILL_'+randomUUID(),reason=tag+' rollback-only source-date verification',checks=[];
await withAuthorizedRdsRollbackVerification(async db=>{
 const owner=await db.prepare("SELECT id,role FROM users WHERE role='OWNER' AND status='ACTIVE' ORDER BY id LIMIT 1").get(),company=await db.prepare('SELECT id FROM tally_companies ORDER BY created_at LIMIT 1').get();assert.ok(owner&&company);
 const modules=createModules({db,config:getConfig()});await modules.ready();
 let reviewer,customer;
 await modules.transactions.run(owner,reason,async()=>{
  reviewer=await db.prepare("INSERT INTO users(name,email,role,password_hash,must_change_password) VALUES(?,?,'OWNER','not-a-login',0) RETURNING id").get(tag,tag+'@example.test');
  customer=await db.prepare('INSERT INTO customers(name,normalized_name,created_by,updated_by) VALUES(?,?,?,?) RETURNING id').get(tag,tag.toLowerCase(),owner.id,owner.id);
 });
 const service=new SupportIntakeService({db,operations:modules.services.operations});
 for(let i=1;i<=10;i++){
  const date='2026-11-'+String(i).padStart(2,'0'),number=tag+'-'+i;
  const reference=(await modules.services.operations.create(owner,'INVOICE',{title:number,customerId:customer.id,ownerId:owner.id,backupId:reviewer.id,reason,payload:{invoiceNumber:number,invoiceDate:date,amount:'100',sourceReference:reason,sourceObservedAt:new Date().toISOString()}})).record;
  let document;
  await modules.transactions.run(owner,reason,async()=>{
   await db.prepare("SELECT set_config('mehta.billing_write','authorized',true)").get();
   // Synthetic source-state fixture only, never legal issuance or persisted demo data.
   document=await db.prepare("INSERT INTO billing_documents(request_key,source,customer_id,invoice_reference_id,number,invoice_date,payload,status,created_by,approved_by,settings_version) VALUES(?,'CRM',?,?,?,?,?::text::jsonb,'ISSUED',?,?,0) RETURNING id").get(randomUUID(),customer.id,reference.id,number,date,JSON.stringify({companyId:company.id,date:'2020-01-01',lines:[],totals:{total:'100'}}),owner.id,reviewer.id);
  });
  const source=await service.invoice(document.id,company.id,customer.id);assert.equal(source.invoice_date,date);assert.equal(source.number,number);
  await assert.rejects(service.invoice(document.id,randomUUID(),customer.id),{status:422});
  await assert.rejects(service.invoice(document.id,company.id,2147483647),{status:422});
  checks.push('Source '+i+': canonical invoice date and customer/company isolation');console.log('PASS',checks.at(-1));
 }
},{productionTransactions:true});
await fs.mkdir('verification-output/meheta-prefill',{recursive:true});await fs.writeFile('verification-output/meheta-prefill/rds-source-dates.json',JSON.stringify({passed:true,checks,rolledBack:true,scope:'Ten synthetic issued-state source fixtures inside one uncommittable RDS rollback transaction. This checks authoritative date selection and scope only, not legal invoice issuance, active Make delivery or whole-workflow acceptance.'},null,2));
console.log(JSON.stringify({passed:checks.length,rolledBack:true}));
