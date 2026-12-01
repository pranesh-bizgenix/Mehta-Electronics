import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkService } from '../src/modules/work/work-service.js';

// Service unit doubles only: no database, customer records or external calls.
function fixture({item = {}, policy = null, inactive = [], permitted = true} = {}) {
  const saved = {id:'coverage-test',status:'OPEN',entity_type:'ENQUIRY',started_at:'2026-12-01T09:00:00.000Z',owner_user_id:1,backup_user_id:null,due_at:null,sla_state:'NOT_CONFIGURED',...item};
  const calls = {updates:[],events:[],audits:[],notifications:[]};
  const service = new WorkService({
    repository:{lockById:async()=>saved,event:async value=>calls.events.push(value),user:async id=>[1,2,3].includes(id)?{id,status:inactive.includes(id)?'INACTIVE':'ACTIVE',backup_user_id:3}:null,update:async(id,fields)=>{calls.updates.push(fields);return {...saved,...fields,updated_at:'2026-12-01T12:00:00.000Z'};}},
    transactions:{run:async(actor,reason,fn)=>fn()},rules:{get:async()=>policy},automation:{},
    access:{require:()=>{if(!permitted)throw new Error('Forbidden');}},
    audit:{record:async value=>calls.audits.push(value)},notifications:{notify:async(...args)=>calls.notifications.push(args)},clock:{now:()=>new Date('2026-12-01T12:00:00.000Z')}
  });
  return {service,calls};
}
const actor={id:9};const payload={ownerUserId:1,backupUserId:2,reason:'Set reviewed coverage'};
const policy={version:7,value:{timezone:'UTC',businessDays:['MON','TUE','WED','THU','FRI'],businessHours:{start:'09:00',end:'17:00'},turnaroundMinutes:{ENQUIRY:60}}};
test('coverage change preserves an existing deadline and records actor/reason',async()=>{
 const {service,calls}=fixture({item:{due_at:'2026-12-02T12:00:00.000Z',sla_state:'RUNNING'}});
 const result=await service.reassign(actor,'coverage-test',payload);
 assert.equal(result.due_at,'2026-12-02T12:00:00.000Z');assert.equal(result.backup_user_id,2);assert.equal(calls.updates[0].due_at,undefined);assert.equal(calls.audits[0].actorId,9);assert.equal(calls.audits[0].reason,payload.reason);assert.equal(calls.notifications.length,1);
});
test('applying policy uses original start, preserves overdue state and audits its rule',async()=>{
 const {service,calls}=fixture({policy});const result=await service.reassign(actor,'coverage-test',{...payload,applySlaPolicy:true});
 assert.equal(result.due_at,'2026-12-01T10:00:00.000Z');assert.equal(result.sla_state,'BREACHED');assert.equal(result.sla_rule_version,7);assert.equal(calls.updates[0].started_at,undefined);assert.equal(calls.events[0].detail.applySlaPolicy,true);
});
test('policy application can calculate a future business-hours deadline',async()=>{
 const {service}=fixture({policy:{...policy,value:{...policy.value,turnaroundMinutes:{ENQUIRY:300}}}});const result=await service.reassign(actor,'coverage-test',{...payload,applySlaPolicy:true});assert.equal(result.due_at,'2026-12-01T14:00:00.000Z');assert.equal(result.sla_state,'RUNNING');
});
for(const [title,options,patch,message] of [
 ['same owner and backup',{}, {backupUserId:1},/differ/],
 ['inactive backup',{inactive:[2]}, {},/Backup owner must be an active/],
 ['unknown backup',{}, {backupUserId:999},/Backup owner must be an active/],
 ['inactive owner',{inactive:[1]}, {},/New owner must be an active/],
 ['missing SLA policy',{}, {applySlaPolicy:true},/Configure a response-time policy/],
 ['reset of existing deadline',{item:{due_at:'2026-12-03T12:00:00.000Z'},policy}, {applySlaPolicy:true},/already has a deadline/],
 ['closed record',{item:{status:'DONE'}}, {},/Closed records/],
 ['unauthorised actor',{permitted:false}, {},/Forbidden/]
])test('rejects '+title+' before writing',async()=>{const {service,calls}=fixture(options);await assert.rejects(service.reassign(actor,'coverage-test',{...payload,...patch}),message);assert.equal(calls.updates.length,0);assert.equal(calls.audits.length,0);});
test('backup-only setup never invents a deadline or activates automation',async()=>{const {service,calls}=fixture();const r=await service.reassign(actor,'coverage-test',payload);assert.equal(r.due_at,null);assert.equal(r.sla_state,'NOT_CONFIGURED');assert.equal(calls.updates[0].sla_state,undefined);});
test('assignee lookup enforces work reassignment permission independently of sales access',async()=>{
 const {service}=fixture();service.repository.activeAssignees=async()=>[{id:1,name:'QA owner'}];assert.deepEqual(await service.assignees(actor),[{id:1,name:'QA owner'}]);
 const denied=fixture({permitted:false}).service;await assert.rejects(denied.assignees(actor),/Forbidden/);
});
