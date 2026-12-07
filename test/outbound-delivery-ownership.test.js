import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {initialReplyOwner,replyOwnershipBlock,makeOwnsInvoiceCopy} from '../src/modules/outbound/delivery-ownership.js';
import {ReplyDraftService} from '../src/modules/outbound/reply-service.js';
import {DocumentDraftService} from '../src/modules/outbound/document-drafts.js';

test('Operations request picker uses its existing kind column and preserves Make ownership',async()=>{
 const id=randomUUID(),companyId=randomUUID();
 const service=new ReplyDraftService({db:{prepare:sql=>({all:async()=>{
  // The Operations intake schema deliberately has kind, not category.
  assert.match(sql,/i\.kind AS category/);assert.doesNotMatch(sql,/\bi\.category\b/);
  return [{id,category:'STOCK',reply_action:null,status:'NEEDS_REVIEW',customer_id:19}];
 }})},outbound:{}});
 const rows=await service.sources({id:47,role:'OWNER'},'OPERATIONS',companyId);
 assert.equal(rows[0].id,id);assert.equal(rows[0].category,'STOCK');assert.equal(rows[0].initialReplyOwner,'MAKE');assert.equal('reply_action' in rows[0],false);
});

for(const department of ['OPERATIONS','CUSTOMER_SUPPORT'])for(const phase of ['ACKNOWLEDGEMENT','RESPONSE'])test(`${department} ${phase}: existing Make sender keeps ownership, even when switched off`,()=>{
 const source={department,makeStatus:'inactive',row:{}};assert.equal(initialReplyOwner(source),'MAKE');assert.match(replyOwnershipBlock(source,phase),/existing Make/);
 assert.equal(replyOwnershipBlock(source,'RESPONSE',{manual:true}),null);
 assert.ok(replyOwnershipBlock(source,'ACKNOWLEDGEMENT',{manual:true}));
});
test('Accounts invoice-copy requests stay with Make; payment follow-ups stay distinct',()=>{
 for(const action of ['REQUEST_INVOICE_COPY','RESEND_EXISTING_INVOICE',undefined])assert.equal(makeOwnsInvoiceCopy({department:'ACCOUNTS',row:{category:'INVOICE',source:{action}}}),true);
 assert.equal(makeOwnsInvoiceCopy({department:'ACCOUNTS',row:{category:'INVOICE',source:{action:'VERIFY_INVOICE_DETAILS'}}}),false);
 assert.equal(initialReplyOwner({department:'ACCOUNTS',row:{category:'PAYMENT_CONFIRMATION'}}),'CRM');
 assert.equal(initialReplyOwner({department:'SALES',row:{}}),'CRM');
});
for(const department of ['OPERATIONS','CUSTOMER_SUPPORT','ACCOUNTS'])test(`${department}: automatic capture cannot create a duplicate initial email draft`,async()=>{
 let inserts=0;
 const service=new ReplyDraftService({db:{prepare:()=>({get:async()=>undefined})},outbound:{createDraft:async()=>{inserts++;}},transactions:{run:async(a,r,fn)=>fn()},audit:{}});
 service.source=async()=>({department,row:{category:department==='ACCOUNTS'?'INVOICE':'STOCK',source:{action:'REQUEST_INVOICE_COPY'}},bank:false,customerId:1,verifiedEmail:true});
 const result=await service.create({id:1},{department,intakeId:randomUUID(),companyId:randomUUID(),phase:'ACKNOWLEDGEMENT',reason:'ZZTEST ownership verification'},true);
 assert.equal(result.status,'AUTOMATION_OWNED');assert.equal(result.draftId,null);assert.equal(inserts,0);
});
test('Historical unsent Make-owned acknowledgement drafts are blocked at the backend send gate',async()=>{
 const service=new ReplyDraftService({});service.context=async()=>({department:'OPERATIONS',phase:'ACKNOWLEDGEMENT'});service.source=async()=>({department:'OPERATIONS',row:{}});
 const result=await service.check({id:randomUUID()});assert.equal(result.passed,false);assert.match(result.message,/second copy/);
});
test('A matching Make invoice-copy request blocks CRM document preparation before any draft insert or LLM call',async()=>{
 let calls=0;
 const service=new DocumentDraftService({db:{prepare:sql=>({get:async()=>sql.includes('FROM crm_accounts_intakes')?{id:randomUUID()}:undefined})},outbound:{},sources:{resolve:async()=>({purpose:'INVOICE',department:'ACCOUNTS',recordId:randomUUID(),customerId:1})},standardizer:{rewrite:async()=>{calls++;}},transactions:{run:async(a,r,fn)=>fn()},audit:{}});
 service.require=async()=>{};
 await assert.rejects(()=>service.prepare({id:1},{purpose:'INVOICE',recordId:randomUUID(),reason:'ZZTEST prevent duplicate copy'}),e=>e.code==='AUTOMATION_OWNED');assert.equal(calls,0);
});
test('Automatic document hooks treat Make ownership as a handled skip, not a failed business action',async()=>{
 let alerts=0;const service=new DocumentDraftService({notifications:{notify:async()=>{alerts++;}}});service.prepare=async()=>{throw Object.assign(Error('Owned by Make'),{code:'AUTOMATION_OWNED',status:409});};
 assert.equal((await service.afterAction({id:1},'INVOICE',randomUUID())).status,'AUTOMATION_OWNED');assert.equal(alerts,0);
});
test('Staff follow-up on an invoice-copy request never automatically attaches the copy again',async()=>{
 let attached=0;const service=new DocumentDraftService({});service.attach=async()=>{attached++;};
 const result=await service.attachReply({id:1},randomUUID(),{department:'ACCOUNTS',row:{category:'INVOICE',invoice_document_id:randomUUID(),source:{action:'REQUEST_INVOICE_COPY'}}},'RESPONSE');assert.equal(result.status,'AUTOMATION_OWNED');assert.equal(attached,0);
});
