import {test} from 'node:test';
import assert from 'node:assert/strict';
import {TallyVisibilityService} from '../src/tally-visibility-service.js';
import {TallyVisibilityRepository} from '../src/tally-visibility-repository.js';
import {importTallySession} from '../src/tally-import.js';
import {replayVisibility} from '../src/tally-visibility-replay.js';

test('bulk maintenance replay excludes rejected exports as well as enforcing its company/session scope',async()=>{
 let bound;const db={prepare:query=>{assert.match(query,/NOT EXISTS.*tally_upload_sessions/s);assert.match(query,/REJECTED/);return{all:async(...args)=>(bound=args,[])};}};
 const result=await replayVisibility(db,{companyId:'company',sessionId:'session'});assert.deepEqual(bound,['company','company','session','session']);assert.equal(result.payloads,0);assert.equal(result.indexed,0);
});

test('rejected source ingestion is blocked before any source or business writes, preserving its rejection reason',async()=>{
 let transactions=0,queries=0;const db={sql:{begin:async callback=>{transactions++;return callback(async(strings)=>{queries++;const query=strings.join('?');if(query.includes('SELECT * FROM tally_upload_sessions'))return[{status:'failed',import_summary:{sourceVerification:{state:'REJECTED'}}}];assert.match(query,/SET LOCAL|SELECT pg_advisory_xact_lock/);return[];});}}};
 await assert.rejects(importTallySession(db,'rejected',{stepwise:true}),e=>e.code==='SOURCE_VERIFICATION_REJECTED'&&e.status===409);assert.equal(transactions,1);assert.equal(queries,3);
});

const companyId='00000000-0000-4000-8000-000000000001';
const url=()=>new URL('https://crm.invalid/?companyId='+companyId);
test('all-snapshot browsing avoids sorting and detoasting every original raw payload',()=>{
 const repository=new TallyVisibilityRepository({});const all=repository.scope(companyId,'vouchers',true,undefined,true);assert.doesNotMatch(all.cte,/raw_record<>/);assert.doesNotMatch(all.cte,/ORDER BY record_key/);assert.match(repository.scope(companyId,'vouchers',true).fullCte,/selected_current/);
});
const accepted={id:'accepted',fields:{'/stored/name':'Accepted'},name:'Accepted',session_id:'good',source_verification:null};
const rejected={...accepted,id:'rejected',name:'Rejected',session_id:'bad',source_verification:'REJECTED'};
function fixture(rows){let created;const repository={company:async()=>({id:companyId}),scope:()=>({}),history:async()=>rows,links:async()=>[],payloads:async()=>[],createLinkedCrm:async args=>(created=args.source,args.source)};const service=new TallyVisibilityService({prepare:()=>({all:async()=>[]})}, {repository});service.context=async()=>({company:{id:companyId},entity:'items',financial:true});return{service,created:()=>created};}

test('default details use accepted fields while explicit rejected history stays inspectable and labelled',async()=>{
 const f=fixture([rejected,accepted]);const detail=await f.service.detail('items','key',url(),{id:1,role:'OWNER'});assert.equal(detail.data.id,'accepted');assert.equal(detail.history.length,2);
 const auditUrl=url();auditUrl.searchParams.set('snapshotId','rejected');const audit=await f.service.detail('items','key',auditUrl,{id:1,role:'OWNER'});assert.equal(audit.data.id,'rejected');assert.equal(audit.data.source_verification,'REJECTED');
});

test('CRM creation selects accepted history and never the newer rejected export',async()=>{
 const f=fixture([rejected,accepted]);await f.service.createCrm('items','key',url(),{id:1,role:'OWNER'});assert.equal(f.created().id,'accepted');
});
test('a rejected-only record cannot create a CRM master',async()=>{
 const f=fixture([rejected]);await assert.rejects(f.service.createCrm('items','key',url(),{id:1,role:'OWNER'}),e=>e.status===404);assert.equal(f.created(),undefined);
});
test('a rejected-only record is not returned as the default detail',async()=>{
 const f=fixture([rejected]);await assert.rejects(f.service.detail('items','key',url(),{id:1,role:'OWNER'}),e=>e.status===404);
});
test('retained rejected payloads cannot repopulate the current index via replay',async()=>{
 let reads=0;const repository=new TallyVisibilityRepository({prepare:()=>({get:async()=>{reads++;return{import_summary:{sourceVerification:{state:'REJECTED'}}};}})});
 await assert.rejects(repository.replay(companyId,'bad'),e=>e.status===409);assert.equal(reads,1);
});
test('replay checks selected-company retained source before exposing verification state',async()=>{
 let parameters;const repository=new TallyVisibilityRepository({prepare:query=>{assert.match(query,/p.company_id=\?/);return{get:async(...args)=>(parameters=args,undefined)};}});
 await assert.rejects(repository.replay(companyId,'other-company-session'),e=>e.status===404);assert.deepEqual(parameters,['other-company-session',companyId]);
});
