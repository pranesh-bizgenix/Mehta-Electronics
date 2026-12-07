import test from 'node:test';
import assert from 'node:assert/strict';
import {assignedReplyMember,replyDepartment,replyAdministrator} from '../src/modules/outbound/reply-access.js';
import {ReplyDraftService} from '../src/modules/outbound/reply-service.js';
import {OPERATING_ROLES} from '../src/modules/access/operating-model.js';

for(const [role,department] of Object.entries({EXECUTIVE:'SALES',MANAGER:'SALES',ACCOUNTS:'ACCOUNTS',OPERATIONS_COORDINATOR:'OPERATIONS',CUSTOMER_SUPPORT:'CUSTOMER_SUPPORT'}))test(`${role} has both existing reply rights and only its assigned department`,()=>{
 const grants=OPERATING_ROLES.find(r=>r.key===role).permissions;assert.ok(grants.includes('outbound.read'));assert.ok(grants.includes('outbound.approve'));
 const staff={id:7,role,status:'ACTIVE'};assert.equal(replyDepartment(staff),department);
 assert.equal(assignedReplyMember(staff,{department,row:{assigned_to:7}}),true);
 assert.equal(assignedReplyMember(staff,{department,row:{assigned_to:8,backup_owner_id:7}}),true);
 assert.equal(assignedReplyMember(staff,{department:department==='SALES'?'ACCOUNTS':'SALES',row:{assigned_to:7}}),false);
 assert.equal(assignedReplyMember({...staff,status:'INACTIVE'},{department,row:{assigned_to:7}}),false);
 assert.equal(assignedReplyMember(staff,{department,row:{assigned_to:8,created_by:7}}),false);
});
test('An explicit staff department overrides the legacy role default; unknown departments fail closed',()=>{
 assert.equal(replyDepartment({role:'EXECUTIVE',department:'Customer Support'}),'CUSTOMER_SUPPORT');
 assert.equal(assignedReplyMember({id:7,role:'EXECUTIVE',status:'ACTIVE',department:'UNKNOWN'},{department:'SALES',row:{assigned_to:7}}),false);
 assert.equal(replyAdministrator({role:'OWNER'}),true);assert.equal(replyAdministrator({role:'MANAGER'}),false);assert.equal(replyAdministrator({role:'ADMIN'}),false);
});
test('Cross-department assignments and unassigned requests fail server-side; Owner keeps cross-department access',async()=>{
 const r=new ReplyDraftService({db:{prepare:()=>({get:async()=>({id:7,role:'ACCOUNTS',status:'ACTIVE'})})}});
 await assert.rejects(()=>r.requireOwner({id:7,role:'ACCOUNTS'},{department:'CUSTOMER_SUPPORT',row:{assigned_to:7}}),{status:403});
 await assert.rejects(()=>r.requireOwner({id:7,role:'ACCOUNTS'},{department:null,row:{assigned_to:7}}),{status:403});
 await r.requireOwner({id:1,role:'OWNER'},{department:'CUSTOMER_SUPPORT',row:{}});
});
test('Only a persisted manual-response audit marker allows self-approval; acknowledgement is always separate',async()=>{
 const r=new ReplyDraftService({outbound:{repository:{get:async()=>({message_category:'staff_follow_up'})}}});
 for(const [phase,manual,expected] of [['RESPONSE',true,true],['RESPONSE',false,false],['ACKNOWLEDGEMENT',true,false],['RESPONSE',undefined,false]]){r.context=async()=>({phase,manual});assert.equal(await r.selfApprovalAllowed('id'),expected);}
});
test('A reply without department context is restricted to Owner/Admin',async()=>{
 // This is not a document draft; supply the existing document-access dependency.
 const r=new ReplyDraftService({outbound:{documents:{assertAccess:async()=>false}}});r.context=async()=>null;
 await assert.rejects(()=>r.assertAccess({id:7,role:'ACCOUNTS'},'id'),{status:403});assert.equal(await r.assertAccess({id:1,role:'OWNER'},'id'),null);
});
test('Manual replies cannot change their original recipient, add CC or move to another subject',async()=>{
 const r=new ReplyDraftService({});r.context=async()=>({phase:'RESPONSE',manual:true});r.source=async()=>({department:'SALES',sender:'a@example.test',subject:'original'});
 const valid={recipients:['a@example.test'],cc:[],subject:'Re: original'};await r.assertManualRecipients('id',valid);
 for(const content of [{...valid,recipients:['b@example.test']},{...valid,cc:['b@example.test']},{...valid,subject:'Different thread'}])await assert.rejects(()=>r.assertManualRecipients('id',content),{status:409});
});

test('Sales reply activity also reaches the linked existing enquiry audit history without copying email content',async()=>{
 const events=[],c={phase:'RESPONSE',manual:true,department:'SALES',intake_id:'source',company_id:'company'};
 const r=new ReplyDraftService({db:{prepare:sql=>({get:async()=>sql.includes('set_config')?{}:{enquiry_id:23},run:async()=>{}})},audit:{record:async e=>events.push(e)}});r.context=async()=>c;
 await r.recordActivity({id:7},'draft','REPLY_SENT','Approved test reply',{providerMessageId:'provider-id'});
 assert.deepEqual(events,[{actorId:7,entity:'ENQUIRY',recordId:23,action:'REPLY_SENT',newValue:{draftId:'draft',intakeId:'source',providerMessageId:'provider-id'},reason:'Approved test reply'}]);
});
