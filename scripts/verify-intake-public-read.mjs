import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const baseURL='https://mehta-controldesk.vercel.app',out='verification-output/meheta-prefill',accounts=JSON.parse(await fs.readFile('.vercel/acceptance/operating-test-accounts.private.json','utf8')),owner=accounts.find(a=>a.role==='OWNER'&&a.verified);assert.ok(owner);
const report={scope:'Real public Owner login and read-only inbox/API/layout checks; no intake, approval, payment or source fixture is saved.',checks:[],errors:[],serverErrors:[],blockedWrites:[]};
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
 const context=await browser.newContext({baseURL,viewport:{width:1440,height:1000}}),page=await context.newPage();page.setDefaultTimeout(60000);
 await context.route('**/api/**',route=>{const q=route.request(),p=new URL(q.url()).pathname;if(!['GET','HEAD','OPTIONS'].includes(q.method())&&!['/api/auth/login','/api/auth/logout'].includes(p)){report.blockedWrites.push(p);return route.abort();}return route.continue();});
 page.on('pageerror',error=>report.errors.push(error.message));page.on('response',r=>{if(new URL(r.url()).origin===baseURL&&r.status()>=500)report.serverErrors.push({path:new URL(r.url()).pathname,status:r.status()});});
 const health=await context.request.get('/api/health');assert.equal(health.status(),200);report.checks.push('Public health returns 200');
 await page.goto('/login');await page.locator('input[name=email]').fill(owner.email);await page.locator('input[name=password]').fill(owner.password);await page.getByRole('button',{name:'Sign in',exact:true}).click();await page.waitForURL('**/dashboard',{timeout:120000});report.checks.push('Normal existing Owner sign-in');
 for(const width of [1440,390])for(const [path,endpoint]of [['/incoming-requests','/api/crm/sales-intake'],['/operations/requests','/api/crm/operations-intake'],['/accounts/incoming','/api/crm/accounts-intake'],['/support/incoming','/api/crm/support-intake']]){
  await page.setViewportSize({width,height:1000});
  const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===endpoint&&r.request().method()==='GET'),page.goto(path)]);
  assert.equal(response.status(),200);assert.ok(Array.isArray((await response.json()).data));await page.locator('main h1').first().waitFor();assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
  report.checks.push(path+' real inbox and layout at '+width+'px');console.log('PASS',report.checks.at(-1));
 }
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.serverErrors,[]);assert.deepEqual(report.blockedWrites,[]);report.passed=true;
}catch(error){report.error=String(error.message).replaceAll(owner.password,'[private]').slice(0,1000);process.exitCode=1;}
finally{await browser.close();await fs.mkdir(out,{recursive:true});await fs.writeFile(out+'/public-read-report.json',JSON.stringify(report,null,2));console.log(JSON.stringify({passed:report.passed??false,checks:report.checks.length,error:report.error}));}
