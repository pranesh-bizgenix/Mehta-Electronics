import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {test} from 'node:test';

const script=path.resolve('scripts/backup-migrate-wsl.mjs');
// Dummy credentials, dry-run only: no client executable or database is opened.
const options={encoding:'utf8',windowsHide:true,env:{...process.env,DATABASE_URL:'postgres://dryrun:unused@mehta-controldesk-db01.chs2eymsy2ec.ap-southeast-2.rds.amazonaws.com/postgres?sslmode=require'}};
test('backup destination refuses drive roots, missing paths and target override flags before connecting',()=>{
 for(const args of [['--backup-directory'],['--backup-directory',path.parse(process.cwd()).root],['--backup-directory','relative-folder'],['--allow-migrations-without-backup']]){
  assert.throws(()=>execFileSync(process.execPath,[script,...args,'--dry-run'],{...options,stdio:'pipe'}));
 }
});
test('bounded parallel backup-only mode supports another drive without weakening the migration freshness gate',{skip:process.platform!=='win32'},()=>{
 const output=execFileSync(process.execPath,[script,'--native','--parallel','--fresh-window-only','--backup-only','--backup-directory',path.resolve('backups'),'--dry-run'],options);
 assert.match(output,/eight minutes/);assert.match(output,/four-worker synchronized/);assert.match(output,/stop without applying migrations/);assert.match(output,/No command, connection, backup or migration was executed/);
 const migration=execFileSync(process.execPath,[script,'--native','--parallel','--fresh-window-only','--backup-directory',path.resolve('backups'),'--dry-run'],options);
 assert.match(migration,/unchanged ten-minute guard/);
});
