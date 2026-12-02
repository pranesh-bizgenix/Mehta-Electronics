import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {getConfig} from '../src/config.js';
import {connectPostgres} from '../src/postgres.js';
import {assertCurrentDatabase} from '../src/database-guard.js';
import {migrationsDirectory} from '../src/migrations.js';

// Read-only release preflight. This never applies SQL files or authorises a
// migration; the existing backup and startup guards remain authoritative.
const args=process.argv.slice(2);
const usage='Usage: node scripts/check-release-schema.mjs [--allow-pending] [--source <prepared-release-directory>]';
let allowPending=false,sourceDirectory=null;
for(let i=0;i<args.length;i++){
 if(args[i]==='--allow-pending'&&!allowPending){allowPending=true;continue;}
 if(args[i]==='--source'&&sourceDirectory===null&&args[i+1]&&!args[i+1].startsWith('--')){sourceDirectory=args[++i];continue;}
 throw new Error(usage);
}
const projectRoot=fs.realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'));
const source=sourceDirectory===null?projectRoot:fs.realpathSync(path.resolve(sourceDirectory));
const relative=path.relative(projectRoot,source);
if(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw new Error('Release source must be inside this existing project.');
const directory=sourceDirectory===null?migrationsDirectory:path.join(source,'database/postgres/migrations');
const sql=connectPostgres(getConfig().databaseUrl);
try{
 await sql.ready();await assertCurrentDatabase(sql);
 const entries=fs.readdirSync(directory).filter(name=>name.endsWith('.sql')).sort();
 if(entries.some((name,index)=>!/^\d{4}_[a-z0-9_-]+\.sql$/.test(name)||Number(name.slice(0,4))!==index+1))throw new Error('Release migration files must have contiguous valid names.');
 const applied=await sql`SELECT name,checksum FROM mehta_schema_migrations ORDER BY name`;
 const names=new Set(applied.map(row=>row.name));
 const unknown=applied.filter(row=>!entries.includes(row.name)).map(row=>row.name);
 const checksumMismatches=applied.filter(row=>entries.includes(row.name)&&row.checksum!==crypto.createHash('sha256').update(fs.readFileSync(path.join(directory,row.name))).digest('hex')).map(row=>row.name);
 const pending=entries.filter(name=>!names.has(name));
 const passed=!unknown.length&&!checksumMismatches.length&&(!pending.length||allowPending);
 console.log(JSON.stringify({mode:'READ_ONLY_RELEASE_SCHEMA_CHECK',source,passed,applied:applied.length,bundled:entries.length,unknown,checksumMismatches,pending},null,2));
 if(!passed)process.exitCode=1;
}finally{await sql.end({timeout:5});}
