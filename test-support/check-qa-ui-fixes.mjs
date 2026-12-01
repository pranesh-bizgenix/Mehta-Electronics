import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import PDFDocument from 'pdfkit';

const build=path.resolve('apps/web/.next');
const out=path.resolve(process.env.QA_OUTPUT_DIR||'.vercel/acceptance/ui-fix-verification');fs.mkdirSync(out,{recursive:true});
const pdf=await new Promise(resolve=>{const doc=new PDFDocument();const buffers=[];doc.on('data',b=>buffers.push(b));doc.on('end',()=>resolve(Buffer.concat(buffers)));doc.text('Browser-only QA preview fixture. No business document.');doc.addPage().text('Second page of the browser-only preview.');doc.end();});
const browser=await chromium.launch({channel:'chromium'});const context=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true});
let permissions=['*'],work={id:'browser-coverage',entityType:'ENQUIRY',entityId:'browser-only',title:'Browser-only coverage check',status:'OPEN',owner:'QA owner',ownerId:1,backup:null,backupId:null,dueAt:null,slaState:'NOT_CONFIGURED',department:'SALES',escalationLevel:0};
let invalidPdf=false,pdfOverride=null;const mutations=[],errors=[],checks=[];const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
const pagination={page:1,pages:1,total:1,pageSize:25};
await context.route('**/*',async route=>{
 const req=route.request(),url=new URL(req.url()),p=url.pathname;
 if(url.origin!=='http://127.0.0.1:3000')return route.abort();
 const json=value=>route.fulfill({json:value});
 if(p.startsWith('/api/')){
  if(p==='/api/auth/me')return json({user:{id:1,role:'OWNER',name:'Browser-only QA Owner',status:'ACTIVE'},permissions,csrfToken:'browser-only',mfa:{required:false}});
  if(p==='/api/v1/me/preferences')return json({data:{theme:'light',density:'comfortable',sidebarCollapsed:false,savedFilters:{}}});
  if(p==='/api/v1/me/work')return json({data:[work],pagination});
  if(p==='/api/v1/work-items/assignees')return json({data:[{id:1,name:'QA owner',status:'ACTIVE'},{id:2,name:'QA backup',status:'ACTIVE'},{id:3,name:'Inactive QA',status:'INACTIVE'}]});
  if(p==='/api/v1/work-items/browser-coverage/reassign'&&req.method()==='POST'){
   const body=req.postDataJSON();mutations.push({path:p,body});work={...work,ownerId:body.ownerUserId,backupId:body.backupUserId,backup:'QA backup',dueAt:body.applySlaPolicy?'2026-12-02T10:00:00Z':null,slaState:body.applySlaPolicy?'RUNNING':'NOT_CONFIGURED'};return json({data:{}});
  }
  if(p==='/api/v1/dashboard/summary')return json({data:{period:{from:'2026-12-01',to:'2026-12-01'},kpis:{},decisions:[]}});
  if(p==='/api/crm/reports/catalogue')return json({data:[{key:'qa_register',label:'Browser QA register'}]});
  if(p==='/api/crm/reports/qa_register')return json({data:{title:'Browser QA register',key:'qa_register',count:1,columns:['reference'],rows:[{reference:'BROWSER-ONLY'}],note:'Browser fixture only',generatedAt:'2026-12-01T10:00:00Z'}});
  if(p==='/api/crm/reports/qa_register/pdf'&&req.method()==='POST'){
   if(invalidPdf==='corrupt')return route.fulfill({status:200,contentType:'application/pdf',body:'%PDF-corrupted document fixture'});
   if(invalidPdf)return route.fulfill({status:200,contentType:'text/html',body:'Not a PDF'});
   return route.fulfill({status:200,contentType:'application/pdf',body:pdfOverride||pdf});
  }
  if(req.method()!=='GET')throw Error('Unexpected mutation blocked '+p);
  if(p==='/api/v1/rules')return json({data:[]});
  if(['/api/tally/companies','/api/v1/notifications','/api/users','/api/crm/portal-admin/staff','/api/crm/portal-admin/memberships'].includes(p))return json({data:[],pagination:{...pagination,total:0}});
  return route.fulfill({status:503,json:{error:'Browser-only fixture: unrelated integration is not configured.',code:'QA_FIXTURE_UNAVAILABLE'}});
 }
 let file;
 if(p.startsWith('/_next/static/'))file=path.join(build,'static',decodeURIComponent(p.slice('/_next/static/'.length)));
 else if(['/dashboard','/reports','/work','/settings/portal-access'].includes(p))file=path.join(build,'server/app',p.slice(1)+(req.headers().rsc==='1'?'.rsc':'.html'));
 else if(p==='/favicon.ico')return route.fulfill({status:204});else return route.fulfill({status:404});
 if(!file.startsWith(build+path.sep)||!fs.existsSync(file))return route.fulfill({status:404});
 return route.fulfill({contentType:file.endsWith('.js')||file.endsWith('.mjs')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.rsc')?'text/x-component':'text/html',body:fs.readFileSync(file)});
});
try{
 await page.goto('http://127.0.0.1:3000/dashboard');await page.getByRole('heading',{name:'Your workspaces',exact:true}).waitFor();assert.equal(await page.getByRole('heading',{name:'Your workspaces',exact:true}).count(),1);assert.equal(await page.locator('#workspace-title').count(),1);checks.push('Dashboard has one workspace section and one heading ID');
 for(const width of [1440,390]){await page.setViewportSize({width,height:900});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));}checks.push('Dashboard fits desktop and mobile');
 await page.setViewportSize({width:1440,height:1000});await page.goto('http://127.0.0.1:3000/settings/portal-access');await page.locator('main').getByRole('link',{name:'Users & roles',exact:true}).waitFor();
 for(const theme of ['light','dark']){await page.evaluate(t=>document.documentElement.setAttribute('data-theme',t),theme);const a=await new AxeBuilder({page}).include('.ds-notice').withRules(['color-contrast']).analyze();assert.equal(a.violations.length,0,JSON.stringify(a.violations));}checks.push('Notice help link passes contrast in light/dark themes');
 await page.goto('http://127.0.0.1:3000/work');await page.getByText('1 records on this page need coverage setup').waitFor();await page.getByRole('button',{name:'Set coverage',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Set work coverage'});await dialog.getByRole('combobox',{name:/Backup person/}).waitFor();assert.equal(await dialog.getByRole('button',{name:'Save coverage',exact:true}).isDisabled(),true);assert.equal(await dialog.getByRole('combobox',{name:/Backup person/}).locator('option[value="1"]').count(),0);assert.equal(await dialog.getByRole('combobox',{name:/Backup person/}).locator('option[value="3"]').count(),0);await dialog.getByRole('combobox',{name:/Backup person/}).selectOption('2');await dialog.getByLabel('Apply the configured response-time policy from the original start time',{exact:true}).check();await dialog.getByRole('textbox',{name:/Reason/}).fill('Browser-only coverage validation');await dialog.getByRole('button',{name:'Save coverage',exact:true}).click();await dialog.waitFor({state:'hidden'});assert.equal(mutations.length,1);assert.deepEqual(mutations[0].body,{ownerUserId:1,backupUserId:2,applySlaPolicy:true,reason:'Browser-only coverage validation'});await page.getByText('QA backup',{exact:true}).waitFor();assert.equal(await page.getByText('1 records on this page need coverage setup').count(),0);checks.push('Coverage setup excludes same/inactive backup, requires input and submits reviewed policy choice');
 permissions=['work.read'];await page.reload();await page.getByRole('heading',{name:'My work',exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'Set coverage',exact:true}).count(),0);checks.push('Read-only staff cannot use coverage mutation controls');permissions=['*'];
 await page.goto('http://127.0.0.1:3000/reports');await page.getByLabel('Report',{exact:true}).selectOption('qa_register');await page.getByLabel(/From date/).fill('2026-12-01');await page.getByLabel(/To date/).fill('2026-12-01');await page.getByRole('button',{name:'Load report',exact:true}).click();await page.getByLabel(/PDF access reason/).fill('Browser-only PDF validation');await page.getByRole('button',{name:'Preview PDF',exact:true}).click();let preview=page.getByRole('dialog',{name:'PDF preview',exact:true});
 await preview.getByText('Read page text',{exact:true}).waitFor();
 const first=await preview.getByRole('link',{name:'Open PDF in a new tab',exact:true}).getAttribute('href');assert.ok(first.startsWith('blob:'));assert.equal(await page.evaluate(async u=>(await fetch(u)).status,first),200);
 const painted=await preview.locator('canvas').evaluate(c=>{const data=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let dark=0,white=0;for(let i=0;i<data.length;i+=4){if(data[i]+data[i+1]+data[i+2]<300)dark++;if(data[i]>245&&data[i+1]>245&&data[i+2]>245)white++;}return {dark,white};});assert.ok(painted.dark>30&&painted.white>500);
 assert.equal(await preview.getByRole('button',{name:'Previous page',exact:true}).isDisabled(),true);await preview.getByRole('button',{name:'Next page',exact:true}).click();await preview.locator('details').getByText('Second page of the browser-only preview.',{exact:true}).waitFor({state:'attached'});assert.equal(await preview.getByRole('button',{name:'Next page',exact:true}).isDisabled(),true);await preview.getByRole('button',{name:'Previous page',exact:true}).click();await preview.getByText('Read page text',{exact:true}).waitFor();checks.push('PDF pages visibly paint text on white canvas; previous/next page boundaries work');
 await preview.getByRole('button',{name:'Reload preview',exact:true}).click();await preview.getByText('Read page text',{exact:true}).waitFor();assert.equal(await preview.getByRole('link',{name:'Open PDF in a new tab',exact:true}).getAttribute('href'),first);const downloadWait=page.waitForEvent('download');await preview.getByRole('link',{name:'Save PDF copy',exact:true}).click();const download=await downloadWait;await download.saveAs(path.join(out,'browser-only-preview.pdf'));assert.ok(fs.readFileSync(path.join(out,'browser-only-preview.pdf')).subarray(0,5).equals(Buffer.from('%PDF-')));checks.push('Validated PDF has fallback links, successful reload and genuine download bytes');
 for(const width of [1440,390]){await page.setViewportSize({width,height:900});await preview.getByText('Read page text',{exact:true}).waitFor();const frame=await preview.locator('canvas').boundingBox();assert.ok(frame.width<=width);await page.screenshot({path:path.join(out,`preview-${width}.png`)});}checks.push('Preview controls and rendered page fit desktop/mobile');
 await preview.getByRole('button',{name:'Close',exact:true}).click();assert.equal(await page.evaluate(async u=>{try{await fetch(u);return true;}catch{return false;}},first),false);checks.push('Closing preview releases its document URL');
 invalidPdf=true;await page.getByRole('button',{name:'Preview PDF',exact:true}).click();await page.getByText('The server did not return a valid PDF. Please try again.',{exact:true}).waitFor();assert.equal(await page.getByRole('dialog',{name:'PDF preview',exact:true}).count(),0);checks.push('Invalid HTML response is shown as an error, never embedded as a PDF');
 invalidPdf='corrupt';await page.getByRole('button',{name:'Preview PDF',exact:true}).click();preview=page.getByRole('dialog',{name:'PDF preview',exact:true});await preview.getByText('The preview could not be rendered.',{exact:false}).waitFor();await preview.getByRole('link',{name:'Open PDF in a new tab',exact:true}).waitFor();checks.push('Corrupt PDF shows a clear renderer error with working fallback controls');
 if(process.env.QA_INVENTORY_FILE){
  await preview.getByRole('button',{name:'Close',exact:true}).click();invalidPdf=false;await page.setViewportSize({width:1440,height:1000});
  const sources=JSON.parse(fs.readFileSync(process.env.QA_INVENTORY_FILE,'utf8')).sources.filter(s=>s.type==='.pdf'&&s.id!=='SRC-001');let pages=0;
  for(const source of sources){
   pdfOverride=fs.readFileSync(source.file);await page.getByRole('button',{name:'Preview PDF',exact:true}).click();preview=page.getByRole('dialog',{name:'PDF preview',exact:true});
   for(let n=1;n<=source.pageCount;n++){
    await preview.getByText('Read page text',{exact:true}).waitFor();
    assert.equal(await preview.getByText(`Page ${n} of ${source.pageCount}`,{exact:true}).count(),1,source.filename);
    assert.ok(await preview.locator('canvas').evaluate(c=>{const a=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let dark=0;for(let i=0;i<a.length;i+=4)if(a[i]+a[i+1]+a[i+2]<450)dark++;return dark>20;}),source.filename);pages++;
    if(n<source.pageCount)await preview.getByRole('button',{name:'Next page',exact:true}).click();
   }
   await preview.getByRole('button',{name:'Close',exact:true}).click();
  }
  checks.push(`All ${pages} pages of ${sources.length} supplied QA report, quotation and invoice PDFs visibly rendered`);
 }
 assert.deepEqual(errors,[]);
}catch(e){console.error(e);await page.screenshot({path:path.join(out,'failure.png')});fs.writeFileSync(path.join(out,'failure.txt'),await page.locator('body').innerText());process.exitCode=1;}
finally{const report={passed:!process.exitCode,scope:'Built frontend in Chromium, all network requests intercepted; browser-only fixtures; no live database/Make/Tally operations. PDF canvas paint, extracted text, pagination and genuine bytes are checked.',checks,errors,mutations};fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));await browser.close();}


