import {getConfig} from '../src/config.js';
import {createDatabase} from '../src/postgres.js';
import {TransactionRunner,AuditRepository} from '../src/core/runtime.js';
import {AccessService} from '../src/modules/access/access-service.js';
import {AccessRepository} from '../src/modules/access/access-repository.js';

// Run after releasing the scoped reply handlers. No grants are removed and no
// role, permission key, approval limit or automation switch is created/changed.
const args=process.argv.slice(2);if(args.some(arg=>arg!=='--apply')||args.length>1)throw Error('Use --apply, or no arguments for a read-only plan.');
const db=createDatabase(getConfig());
try{
 await db.ready();
 const repository=new AccessRepository(db),transactions=new TransactionRunner(db),audit=new AuditRepository(db);
 const access=new AccessService({repository,transactions,audit});await access.load();
 const roles=(await repository.roles()).filter(r=>r.status==='ACTIVE'&&['EXECUTIVE','MANAGER','OPERATIONS_COORDINATOR','ACCOUNTS','CUSTOMER_SUPPORT','ADMIN'].includes(r.key));
 const grants=await repository.grants(),changes=[];
 for(const role of roles)for(const permission of ['outbound.read','outbound.approve'])if(!grants.some(g=>g.role_key===role.key&&g.permission_key===permission))changes.push({role:role.key,permission});
 if(args.includes('--apply')){
  const owner=await db.prepare("SELECT id,role FROM users WHERE role='OWNER' AND status='ACTIVE' ORDER BY id LIMIT 1").get();if(!owner)throw Error('An active Owner is required.');
  await transactions.run(owner,'Enable assigned department reply review and sending',async()=>{for(const change of changes)await access.setGrant(owner,{...change,granted:true,reason:'Enable assigned department reply review and sending; source scope remains enforced.'});});
 }
 console.log(JSON.stringify({mode:args.includes('--apply')?'APPLIED':'READ_ONLY_PLAN',changes,owner:'Existing full access retained',automationSwitches:'Unchanged'}));
}finally{await db.close();}
