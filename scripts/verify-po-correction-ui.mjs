import fs from 'node:fs';import assert from 'node:assert/strict';import {chromium} from 'playwright';
const base=process.argv[2]||'https://mehta-controldesk.vercel.app';assert.match(base,/^https:\/\/mehta-controldesk(?:-[a-z0-9-]+)?\.vercel\.app$/);
const decode=file=>{const b=fs.readFileSync(file);return JSON.parse((b[0]===255?b.toString('utf16le'):b.toString()).replace(/^\uFEFF/,''));};
const owner=decode('.vercel/acceptance/operating-test-accounts.private.json').find(a=>a.role==='OWNER'&&a.verified);assert.ok(owner);
const headers=base==='https://mehta-controldesk.vercel.app'?{}:{'x-vercel-protection-bypass':Object.keys(decode('.vercel/acceptance/project-before-git-push.private.json').protectionBypass)[0]};
const auth=await fetch(base+'/api/auth/login',{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify({email:owner.email,password:owner.password}),signal:AbortSignal.timeout(15000)});assert.equal(auth.status,200);const login=await auth.json();assert.equal(login.mfa.required,false);
const cookieRows=auth.headers.getSetCookie(),cookie=cookieRows.map(c=>c.split(';')[0]).join('; '),browser=await chromium.launch({headless:true}),context=await browser.newContext({baseURL:base,extraHTTPHeaders:headers}),results=[];
const intakeId='11111111-1111-4111-8111-111111111111',companyId='7272c73b-f6a5-46ee-93fe-d87ee2a6c336';let captured;
try{
 await context.addCookies(cookieRows.map(c=>{const [name,...value]=c.split(';')[0].split('=');return {name,value:value.join('='),url:base,httpOnly:true,secure:true,sameSite:'Strict'};}));
 await context.route('**/api/v1/messages/reply-sources?**',r=>r.fulfill({json:{data:[{id:intakeId,customer_id:999999,customer_name:'TEST UI only',status:'RECEIVED',version:1,reference:'TEST-PO-CORRECTION',correction_order_id:999999}]}}));
 await context.route('**/api/v1/messages/reply-drafts',async r=>{assert.equal(r.request().method(),'POST');captured=r.request().postDataJSON();await r.fulfill({status:409,json:{error:{code:'TEST_CAPTURE_ONLY',message:'TEST request captured. No draft was saved.'}}});});
 for(const width of [1440,390]){
  captured=null;const page=await context.newPage({viewport:{width,height:1000}});await page.setViewportSize({width,height:1000});
  await page.goto('/messages?'+new URLSearchParams({department:'SALES',intakeId,companyId}),{waitUntil:'networkidle',timeout:45000});
  const dialog=page.getByRole('dialog',{name:'Prepare reply draft',exact:true});await dialog.waitFor();await dialog.getByLabel('Received request',{exact:true}).selectOption(intakeId);await dialog.getByLabel('Response purpose',{exact:true}).selectOption('PO_CORRECTION');
  await dialog.getByText('Request a corrected PO',{exact:true}).waitFor();assert.equal(await dialog.getByLabel('Your reply (English or Hinglish)',{exact:true}).count(),0);
  await dialog.getByLabel('Preparation reason',{exact:true}).fill('TEST UI capture only; no business writes');await dialog.getByRole('button',{name:'Generate draft',exact:true}).click();await dialog.getByText('TEST request captured. No draft was saved.',{exact:false}).waitFor();
  assert.equal(captured.kind,'PO_CORRECTION');assert.equal(captured.phase,'RESPONSE');assert.equal(captured.intakeId,intakeId);assert.equal(captured.companyId,companyId);assert.equal(captured.standardize,true);assert.equal(captured.proposal,undefined);assert.equal(captured.orderId,undefined);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);results.push({width,sourceLinked:true,correctionPurpose:true,serverDerivedFacts:true,submitCaptured:true,pageOverflow:false});await page.close();
 }
 console.log(JSON.stringify({status:'PASS',results,realEmailsSent:0,businessWrites:0,scope:'Actual deployed composer with intercepted source/submit; service/database behavior is verified separately'}));
}finally{await browser.close();await fetch(base+'/api/auth/logout',{method:'POST',headers:{...headers,origin:base,'x-csrf-token':login.csrfToken,cookie},signal:AbortSignal.timeout(10000)}).catch(()=>{});}
