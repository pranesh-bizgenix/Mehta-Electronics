import { createControlDeskServer } from './controldesk-server.js';
import { createApp } from './app.js';
import { getConfig } from './config.js';
import { openDatabase } from './db.js';
import { markStalledRuns } from './tally-import.js';

const dev=process.argv.includes('--dev');
process.env.NODE_ENV ||= dev?'development':'production';
process.env.NEXT_DIST_DIR ||= dev?'.next-dev':'.next';
let config;
try { config = getConfig(); }
catch (error) {
  console.error(['LOCAL_REVIEW_PRODUCTION_FORBIDDEN','MFA_PRODUCTION_REQUIRED','MFA_ENCRYPTION_KEY_REQUIRED'].includes(error.code) ? error.message : 'ControlDesk configuration is invalid. Check the local configuration.');
  process.exit(1);
}
let db,app,combined;
// Bind the same listener while booting. APIs still await the verified database
// and existing application bootstrap; no permission or migration guard is bypassed.
const applicationReady=(async()=>{
 try{db=await openDatabase(config);}
 catch(error){console.error(['DATABASE_GUARD_REJECTED','MIGRATION_BACKUP_REQUIRED','ACTIVE_OWNER_REQUIRED'].includes(error.code)?error.message:'ControlDesk could not open its required PostgreSQL database. Check the local configuration.');throw error;}
 app=createApp({db,config});
 await app.tallyWrite.initialize();
 return app;
})();
void applicationReady.catch(()=>{});
try{
 combined=await createControlDeskServer({api:async(req,res)=>(await applicationReady)(req,res),host:config.host,port:config.port,dev,listenBeforeReady:true});
 await applicationReady;
}catch{
 if(combined)await combined.close().catch(()=>{});
 if(app)await app.close().catch(()=>{});
 if(db)await db.close().catch(()=>{});
 console.error('ControlDesk could not finish startup. Check database access and the production build.');process.exit(1);
}
const {server}=combined;
const stalledRunTimer=setInterval(()=>markStalledRuns(db.sql,config.tallyStalledRunMinutes).catch(error=>console.error('Stalled-run maintenance failed:',error.code||error.name)),30_000);
stalledRunTimer.unref();
if (config.schedulerEnabled) app.modules.scheduler.start();

server.once('error',error=>{
  console.error(error.code==='EADDRINUSE'?'ControlDesk is already running on this port. Open its address or stop it before restarting.':'ControlDesk could not open its listening port.');
  void shutdown(1);
});
{
  console.log(`ControlDesk: http://${config.host}:${config.port}`);
  console.log('CRM, Tally data and connector configuration share this address.');
  console.log('PostgreSQL connected. Tally connector is READ-ONLY.');
}

let stopping=false;
async function shutdown(exitCode=0) {
  if(stopping)return;stopping=true;
  setTimeout(() => process.exit(1), 5000).unref();
  clearInterval(stalledRunTimer);
  try {const closing=combined.close();await app.close(); await db.close();await closing; process.exit(exitCode);}
  catch { console.error('ControlDesk could not finish shutdown.'); process.exit(1); }
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
