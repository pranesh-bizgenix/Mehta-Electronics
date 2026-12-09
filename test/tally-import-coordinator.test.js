import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createTallyImportCoordinator,tallyImportRunning,tallyFinalizationRequested} from '../src/tally-import-coordinator.js';
import {summarizeDatasetReceipts,importTallySession} from '../src/tally-import.js';
test('record-window configuration cannot exceed its server-side safety ceiling',async()=>{
 for(const recordWindowLimit of [0,-1,251,Infinity,1.5,'250'])await assert.rejects(importTallySession({},'VERIFY-session',{recordWindowLimit}),/Invalid source record window limit/);
});
test('persisted indexing intent survives overwritten job messages but a partial upload cannot start itself',()=>{
 assert.equal(tallyFinalizationRequested({import_status:'indexing',indexing_requested:false}),true);
 assert.equal(tallyFinalizationRequested({import_status:null,indexing_requested:true}),true);
 for(const import_status of [null,undefined,'receiving','failed'])assert.equal(tallyFinalizationRequested({import_status,indexing_requested:false}),false);
});

test('status probes distinguish another instance holding the import lock from an interrupted import',async()=>{
  let transactions=0;
  for(const acquired of [false,true]){
    const sql={begin:async callback=>{transactions++;return callback(async(strings,...values)=>{assert.match(strings.join('?'),/pg_try_advisory_xact_lock/);assert.deepEqual(values,['VERIFY-session']);return [{acquired}];});}};
    assert.equal(await tallyImportRunning(sql,'VERIFY-session'),!acquired);
  }
  assert.equal(transactions,2);
});

test('coordinator advances committed dataset steps and keeps one task until final completion',async()=>{
 let calls=0;const coordinator=createTallyImportCoordinator(async()=>({status:++calls<4?'indexing':'stored'}));
 const first=coordinator.start('VERIFY-session');assert.equal(coordinator.start('VERIFY-session'),first);
 assert.deepEqual(await first,{status:'stored'});assert.equal(calls,4);assert.equal(coordinator.isPending('VERIFY-session'),false);
});
test('foreground advance commits one step, shares concurrent polls and resumes from persistence',async()=>{
 let calls=0,release;const coordinator=createTallyImportCoordinator(async()=>{calls++;await new Promise(resolve=>{release=resolve;});return{status:calls===1?'indexing':'stored'};});
 const first=coordinator.advance('VERIFY-session');assert.equal(coordinator.advance('VERIFY-session'),first);await Promise.resolve();assert.equal(calls,1);release();assert.equal((await first).status,'indexing');assert.equal(coordinator.isPending('VERIFY-session'),false);assert.equal(calls,1);
 const second=coordinator.advance('VERIFY-session');await Promise.resolve();release();assert.equal((await second).status,'stored');assert.equal(calls,2);
});
test('foreground failures reach the caller and leave the next resume available',async()=>{
 let attempts=0;const coordinator=createTallyImportCoordinator(async()=>{if(++attempts===1)throw Error('VERIFY-interrupted');return{status:'stored'};});await assert.rejects(coordinator.advance('VERIFY-session'),/VERIFY-interrupted/);assert.equal(coordinator.isPending('VERIFY-session'),false);assert.equal((await coordinator.advance('VERIFY-session')).status,'stored');
});

test('resumed summaries use existing committed receipts without double counting prior work',()=>{
 const prior={companyId:'company',sessionId:'session',customers:9999,vouchers:9999,salesDocuments:{quotations:2,enquiries:0}};
 const receipts=[['ledgersXml','imported',10,10,0],['stockXml','partial',20,19,1],['vouchersXml','imported',30,30,0],['salesDocumentsXml','imported',2,2,0],['salesOrdersXml','received_empty',0,0,0],['purchaseOrdersXml','imported',3,3,0],['groupsXml','failed',0,0,0]].map(([dataset,status,payload_count,imported_count,quarantined_count])=>({dataset,status,payload_count,imported_count,quarantined_count,error:status==='failed'?'source rejected':null}));
 const summary=summarizeDatasetReceipts(prior,receipts);
 assert.equal(summary.customers,10);assert.equal(summary.items,19);assert.equal(summary.vouchers,35);assert.equal(summary.quarantined,1);assert.equal(summary.datasets.groupsXml.status,'failed');assert.equal(summary.datasets.salesOrdersXml.status,'received_empty');
 assert.deepEqual(summary.salesDocuments,prior.salesDocuments);assert.deepEqual(summarizeDatasetReceipts(summary,receipts),summary);
});

test('concurrent finalization requests share one import until it settles',async()=>{
 let finish,calls=0;
 const coordinator=createTallyImportCoordinator(async id=>{calls++;assert.equal(id,'VERIFY-session');await new Promise(resolve=>{finish=resolve;});return {status:'stored'};});
 const first=coordinator.start('VERIFY-session');
 assert.equal(coordinator.start('VERIFY-session'),first);
 assert.equal(coordinator.isPending('VERIFY-session'),true);
 await Promise.resolve();assert.equal(calls,1);finish();
 assert.deepEqual(await first,{status:'stored'});
 assert.equal(coordinator.isPending('VERIFY-session'),false);
});
test('an indexing exception is contained and allows the retained session to retry',async()=>{
 let calls=0;
 const coordinator=createTallyImportCoordinator(()=>{calls++;if(calls===1)throw new Error('VERIFY-transient');return {status:'stored'};});
 assert.equal(await coordinator.start('VERIFY-session'),undefined);
 assert.equal(coordinator.isPending('VERIFY-session'),false);
 assert.deepEqual(await coordinator.start('VERIFY-session'),{status:'stored'});
 assert.equal(calls,2);
});
