import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {withAuthorizedRdsRollbackVerification} from '../test-support/transaction.js';
import {tallyFixture} from '../test-support/tally-fixture.js';
import {createConnectorStore} from '../src/connector-store.js';import {getConfig} from '../src/config.js';
await withAuthorizedRdsRollbackVerification(async db=>{
 const fixture=await tallyFixture(db,'ZZTEST_PROGRESS_'+randomUUID()),job=randomUUID(),store=createConnectorStore(getConfig(),{database:db.sql});
 await db.sql`INSERT INTO tally_sync_jobs(id,connector_id,company_name,status) VALUES(${job},${fixture.connector},'ZZTEST progress','running')`;
 await db.sql`UPDATE tally_upload_sessions SET status='receiving',sync_job_id=${job} WHERE id=${fixture.session}`;
 const current=()=>store.status({readOnly:true});
 let status=await current(),upload=status.uploads.find(u=>u.id===fixture.session);assert.equal(upload.received_chunks,0);assert.equal(upload.last_chunk_at,null);
 const command={sessionId:fixture.session,field:'groupsXml',sequence:0,content:'<ENVELOPE>ZZTEST_PRIVATE_XML_NOT_IN_STATUS</ENVELOPE>'};
 await store.append({id:fixture.connector},command);await store.append({id:fixture.connector},command);
 status=await current();upload=status.uploads.find(u=>u.id===fixture.session);assert.equal(upload.received_chunks,1);assert.equal(upload.sync_job_id,job);assert.ok(upload.last_chunk_at);assert.equal(status.jobs.find(j=>j.id===job).record_count,0);
 assert.ok(!JSON.stringify(status).includes('ZZTEST_PRIVATE_XML_NOT_IN_STATUS'));assert.ok(!JSON.stringify(status).includes('access_token_hash'));
 await assert.rejects(()=>store.append({id:randomUUID()},command),{status:404});
 console.log(JSON.stringify({passed:true,checks:['Empty upload has zero chunks and no invented timestamp','Exact chunk retry remains one received chunk','Delivery progress is distinct from zero indexed records','Status exposes metadata without XML or credential hashes','Another connector cannot append'],rolledBack:true}));
},{productionTransactions:true});
