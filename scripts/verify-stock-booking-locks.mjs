// Independent real PostgreSQL sessions, both read-only. No business fixtures.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {getConfig} from '../src/config.js';
import {createDatabase} from '../src/postgres.js';
import {StockBookingService} from '../src/modules/stock/booking.js';
if(process.env.VERIFY_AUTHORIZED_RDS_ROLLBACK!=='true')throw new Error('Explicit guarded database-verification opt-in is required.');
const first=createDatabase(getConfig()),second=createDatabase(getConfig());
try{
 await first.withConnection(async()=>{
  await first.exec('BEGIN READ ONLY');
  try{
   await first.prepare("SELECT set_config('lock_timeout','5s',true),pg_advisory_xact_lock(812731)").get();
   await second.withConnection(async()=>{
    await second.prepare("SELECT set_config('default_transaction_read_only','on',false),set_config('lock_timeout','1000ms',false)").get();
    await assert.rejects(()=>new StockBookingService({db:second}).command({id:1,role:'OWNER'},1,{requestKey:randomUUID(),version:1,mode:'WAIT_COMPLETE',lines:[],reason:'VERIFY- readonly independent booking lock check'}),e=>e.code==='55P03');
   });
   console.log('PASS: a second real session cannot enter the booking transaction while the shared order-stock lock is held. Both sessions were read-only.');
  }finally{await first.exec('ROLLBACK');}
 });
}finally{await first.close();await second.close();}
