import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {getConfig} from '../src/config.js';
import {connectPostgres} from '../src/postgres.js';
import {assertCurrentDatabase} from '../src/database-guard.js';
import {createDatabaseBackup} from '../src/database-backup.js';
import {recordBackupReceipt} from '../src/migration-backup.js';
import {applyMigrations,migrationsDirectory} from '../src/migrations.js';

// Operational helper: one existing database, one pending additive migration,
// a fresh full verified backup, then the unchanged guarded migration runner.
const directory=process.argv[2];
if(process.argv.length!==3||!directory||!path.isAbsolute(directory)||path.resolve(directory)===path.parse(path.resolve(directory)).root)throw Error('Provide an absolute backup folder, not a drive root. No database/guard override is supported.');
const sql=connectPostgres(getConfig().databaseUrl),expected='0090_customer_discount_ceiling.sql';
try{
 const database=await assertCurrentDatabase(sql);
 const applied=await sql`SELECT name,checksum FROM mehta_schema_migrations ORDER BY name`;
 const entries=fs.readdirSync(migrationsDirectory).filter(n=>n.endsWith('.sql')).sort();
 for(const row of applied){if(!entries.includes(row.name)||crypto.createHash('sha256').update(fs.readFileSync(path.join(migrationsDirectory,row.name),'utf8')).digest('hex')!==row.checksum)throw Error('Migration history/checksum changed; refusing to proceed.');}
 const pending=entries.filter(name=>!applied.some(r=>r.name===name));
 if(!pending.length){console.log(JSON.stringify({status:'CURRENT',applied:0}));}
 else{
  if(pending.length!==1||pending[0]!==expected)throw Error('Exactly migration 0090 must be pending.');
  const createdAt=new Date().toISOString(),name=`${database}-${createdAt.replace(/[:.]/g,'-')}-${crypto.randomBytes(4).toString('hex')}.dump`,file=path.join(directory,name);
  console.log('Creating and verifying a full same-database backup before changing the schema.');
  await createDatabaseBackup(getConfig().databaseUrl,file);
  const hash=crypto.createHash('sha256');for await(const chunk of fs.createReadStream(file))hash.update(chunk);
  const receipt={database,file:name,createdAt,size:fs.statSync(file).size,sha256:hash.digest('hex')};
  fs.writeFileSync(file+'.json',JSON.stringify(receipt)+'\n',{flag:'wx',mode:0o600});await recordBackupReceipt(sql,receipt);
  const result=await applyMigrations(sql,{backupDirectory:directory});
  console.log(JSON.stringify({status:'APPLIED',...result,backupVerified:true,customerValuesSeeded:false,defaultsChanged:false}));
 }
}catch(error){
 fs.mkdirSync('.vercel/acceptance',{recursive:true});fs.writeFileSync('.vercel/acceptance/customer-discount-migration-error.private.json',JSON.stringify({name:error.name,code:error.code,message:error.message}),{mode:0o600});
 console.error(JSON.stringify({status:'BLOCKED',code:error.code||null,message:'Backup or migration guard did not pass; private diagnostic saved. No guard was bypassed.'}));process.exitCode=1;
}finally{await sql.end({timeout:5});}
