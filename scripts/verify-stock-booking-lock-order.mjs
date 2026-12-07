// Lock-only operational check. No business DML; both transactions roll back.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {getConfig} from '../src/config.js';
import {createDatabase} from '../src/postgres.js';
import {StockBookingService} from '../src/modules/stock/booking.js';
if(process.env.VERIFY_AUTHORIZED_RDS_ROLLBACK!=='true')throw Error('Explicit database verification opt-in required.');
const config=getConfig(),target=new URL(config.databaseUrl);
if(target.hostname!=='mehta-controldesk-db01.chs2eymsy2ec.ap-southeast-2.rds.amazonaws.com'||target.pathname!=='/postgres'||target.searchParams.get('sslmode')!=='require')throw Error('Unexpected verification target.');
const first=createDatabase(config),second=createDatabase(config);
try{
 const order=await first.prepare("SELECT sales_order_id,version,status FROM crm_order_workflows WHERE status IN ('CANCELLED','DELIVERED','DISPATCHED') ORDER BY sales_order_id DESC LIMIT 1").get();
 const owner=await first.prepare("SELECT id,role FROM users WHERE role='OWNER' AND status='ACTIVE' ORDER BY id LIMIT 1").get();
 assert.ok(order&&owner,'A retained terminal order and active Owner are required; no fixtures will be created.');
 await first.withConnection(async()=>{
  await first.exec('BEGIN');let pending;
  try{
   const firstPid=(await first.prepare("SELECT pg_backend_pid() AS id,set_config('lock_timeout','5s',true),set_config('statement_timeout','10s',true)").get()).id;
   await first.prepare('SELECT sales_order_id FROM crm_order_workflows WHERE sales_order_id=? FOR UPDATE').get(order.sales_order_id);
   let secondPid,rejection,readySignal;const ready=new Promise(resolve=>{readySignal=resolve;});pending=second.withConnection(async()=>{
    secondPid=(await second.prepare("SELECT pg_backend_pid() AS id,set_config('lock_timeout','8s',false),set_config('statement_timeout','10s',false)").get()).id;readySignal();
    await assert.rejects(()=>new StockBookingService({db:second}).command(owner,order.sales_order_id,{requestKey:randomUUID(),version:order.version,mode:'WAIT_COMPLETE',lines:[],reason:'VERIFY- terminal-order lock-only regression'}),error=>{rejection={code:error.code,message:error.message};return error.status===409;});
   });
   await Promise.race([ready,pending]);
   let blocked=false;const deadline=Date.now()+15000;
   while(Date.now()<deadline){
    if(secondPid){const row=await first.prepare('SELECT ?::integer=ANY(pg_blocking_pids(?::integer)) AS blocked').get(firstPid,secondPid);if(row?.blocked){blocked=true;break;}}
    await new Promise(resolve=>setTimeout(resolve,100));
   }
   if(!blocked)console.log(JSON.stringify({observer:'lock-only',firstPid,secondPid,rejection}));
   assert.ok(blocked,'The actual booking command must wait on the order row before taking warehouse custody.');
   assert.equal((await first.prepare('SELECT pg_try_advisory_xact_lock(73429983) AS acquired').get()).acquired,true,'Packing must be able to complete its warehouse lock while booking waits for its order.');
  }finally{await first.exec('ROLLBACK');if(pending)await pending;}
 });
 const after=await first.prepare('SELECT version,status FROM crm_order_workflows WHERE sales_order_id=?').get(order.sales_order_id);assert.equal(after.version,order.version);assert.equal(after.status,order.status);
 console.log('PASS: independent sessions confirmed order-before-warehouse locking; terminal-order rejection and rollback left its version and status unchanged.');
}finally{await first.close();await second.close();}
