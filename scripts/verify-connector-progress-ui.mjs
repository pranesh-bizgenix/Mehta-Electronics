import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';import {chromium} from 'playwright';
// Compiled UI with captured requests only: no listener, credentials or live API.
const browser=await chromium.launch({headless:true}),checks=[],errors=[];
try{for(const width of [1440,390]){
 const context=await browser.newContext({baseURL:'http://127.0.0.1:3000',viewport:{width,height:950}}),page=await context.newPage();let reads=0;
 page.on('pageerror',e=>errors.push(e.message));await page.clock.install();
 const connector={id:'current',profile_name:'SAMPLE profile',expected_company_name:'SAMPLE company',machine_name:'SAMPLE PC',connector_version:'1.3.15',connection_state:'uploading',status:'active',last_seen_at:'2026-12-10T06:00:00Z',heartbeat_at:'2026-12-10T06:00:00Z',last_sync_at:null,selected_company:'SAMPLE company'};
 await context.route('**/*',async route=>{
  const req=route.request(),u=new URL(req.url());assert.equal(u.origin,'http://127.0.0.1:3000');assert.equal(req.method(),'GET','This progress page must not make a business mutation');
  if(u.pathname.startsWith('/_next/static/')){const root=path.resolve('apps/web/.next/static'),file=path.resolve(root,'.'+u.pathname.slice('/_next/static'.length));assert.ok(file.startsWith(root+path.sep));return route.fulfill({body:await fs.readFile(file),contentType:file.endsWith('.css')?'text/css':'application/javascript'});}
  if(u.pathname.startsWith('/api/')){let body={data:[]};
   if(u.pathname==='/api/auth/me')body={user:{id:1,name:'SAMPLE Owner',email:'sample@example.test',role:'OWNER',status:'ACTIVE',mustChangePassword:false},permissions:['*'],csrfToken:'sample-only',mfa:{required:false}};
   else if(u.pathname==='/api/v1/me/preferences')body={data:{theme:'light',density:'comfortable',sidebarCollapsed:false,savedFilters:{}}};
   else if(u.pathname==='/api/v1/me/badges')body={data:{}};
   else if(u.pathname==='/api/tally-connector/status'){reads++;body={connectors:[{...connector,id:'pending',connection_state:'awaiting_pairing',machine_name:null,heartbeat_at:null,last_seen_at:null},connector,{...connector,id:'previous',status:'revoked',connection_state:'revoked'}],jobs:[{id:'job',connector_id:'current',company_name:'SAMPLE company',status:'running',record_count:0,message:reads>1?'Indexing retained XML':null,started_at:'2026-12-10T06:00:00Z',completed_at:null}],uploads:[{id:'upload',connector_id:'current',sync_job_id:'job',status:'receiving',received_chunks:reads>1?241:240,last_chunk_at:'2026-12-10T06:00:00Z'}]};}
   return route.fulfill({contentType:'application/json',body:JSON.stringify(body)});
  }
  if(u.pathname==='/tally/connector')return route.fulfill({contentType:'text/html',body:await fs.readFile('apps/web/.next/server/app/tally/connector.html')});
  return route.fulfill({status:204,body:''});
 });
 await page.goto('/tally/connector');await page.getByText('240 chunks received',{exact:true}).waitFor();await page.getByText('Awaiting indexing',{exact:true}).waitFor();
 assert.ok(await page.getByRole('link',{name:'View detailed sync progress'}).isVisible());checks.push(width+'px separates received chunks from indexed business records');
 await page.clock.fastForward(16000);await page.getByText('241 chunks received',{exact:true}).waitFor();await page.getByText('Preparing CRM records',{exact:true}).waitFor();checks.push(width+'px refreshes progress and shows the indexing phase without a manual click or business mutation');
 await page.getByLabel('Connector profile',{exact:true}).selectOption('previous');await page.getByRole('button',{name:'View the active connection'}).waitFor();await page.getByRole('button',{name:'View the active connection'}).click();await page.getByText('241 chunks received',{exact:true}).waitFor();checks.push(width+'px retains old pairing history and offers the active connection');
 await page.getByLabel('Connector profile',{exact:true}).selectOption('pending');await page.getByText('This entry is a new pairing request.',{exact:false}).waitFor();assert.ok(await page.getByRole('button',{name:'View the active connection'}).isVisible());await page.getByRole('button',{name:'View the active connection'}).click();await page.getByText('241 chunks received',{exact:true}).waitFor();checks.push(width+'px distinguishes an unused pairing request from the running connection without re-pairing');
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await context.close();
}assert.deepEqual(errors,[]);console.log(JSON.stringify({mode:'CAPTURED_BROWSER_NO_EXTERNAL_API',status:'PASS',checks}));}finally{await browser.close();}
