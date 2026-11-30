import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
const run=promisify(execFile),root=process.cwd(),baseline='bb982ab';
const scopes=['src/modules/sales-intake','src/modules/operations-intake','src/modules/accounts-intake','src/modules/support-intake','apps/web/features/incoming-requests','apps/web/features/operations-intake','apps/web/features/accounts-intake','apps/web/features/support-intake'];
const changed=(await run('git',['diff','--name-only',baseline,'HEAD','--',...scopes])).stdout.trim().split(/\r?\n/).filter(Boolean);
if(changed.length!==15)throw Error('Expected exactly the reviewed fifteen autofill runtime files.');
const version=(await run('git',['rev-parse','--short','HEAD'])).stdout.trim(),folder=path.join(root,'.vercel','intake-prefill-release-'+version);
await fs.mkdir(folder); // Refuse to reuse or overwrite an earlier prepared release.
const archive=folder+'.tar';await run('git',['archive','--format=tar','--output='+archive,baseline]);
await run('tar',['-xf',archive,'-C',folder]);
for(const file of changed){const target=path.join(folder,file);await fs.mkdir(path.dirname(target),{recursive:true});await fs.copyFile(path.join(root,file),target);}
// Match the 85 already-applied migrations; unrelated pending 0086 is not bundled.
const migration='database/postgres/migrations/0085_reviewed_performance_planning.sql';
await fs.copyFile(path.join(root,migration),path.join(folder,migration));
await fs.mkdir(path.join(folder,'.vercel'),{recursive:true});await fs.copyFile(path.join(root,'.vercel/project.json'),path.join(folder,'.vercel/project.json'));
const files=[];for(const name of changed)files.push({name,sha256:createHash('sha256').update(await fs.readFile(path.join(folder,name))).digest('hex')});
await fs.mkdir('verification-output/meheta-prefill',{recursive:true});
await fs.writeFile('verification-output/meheta-prefill/release-manifest.json',JSON.stringify({baseline,sourceRevision:version,folder,migrations:85,files,scope:'Autofill-only projection over the current public release. Older local planning/support-file changes are not part of this deployment.'},null,2));
console.log(JSON.stringify({folder,sourceRevision:version,files:files.length,migrations:85}));
