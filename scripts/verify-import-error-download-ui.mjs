import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {priceWorkbookFixture} from '../test-support/xlsx-fixture.js';
import {PO_HEADERS} from '../src/modules/order-imports/domain.js';

const option=name=>{const at=process.argv.indexOf(name);if(at<0||!process.argv[at+1])throw new Error('Required: '+name);return process.argv[at+1];};
const origin=new URL(option('--base-url'));if(origin.username||origin.password||origin.protocol!=='https:'||!origin.hostname.startsWith('mehta-controldesk-')||!origin.hostname.endsWith('.vercel.app'))throw new Error('Use this CRM private candidate.');
const output=path.resolve(option('--output'));fs.mkdirSync(output,{recursive:true});
const report={mode:'COMPILED_CANDIDATE_UI_WITH_FICTIONAL_IN_MEMORY_API_FIXTURES',checks:[],unexpected:[],errors:[],businessWrites:0},company='00000000-0000-4000-8000-000000000001';
let browser,page;
const csv='\uFEFF"Worksheet / source","Source row","Reference","Product code","Validation issues"\r\n"SAMPLE","76","SAMPLE-PO","SAMPLE-UNKNOWN","OPEN_QUANTITY_EXCEEDS_PO_QUANTITY"\r\n';
try{
 browser=await chromium.launch({channel:'chrome',headless:true});const context=await browser.newContext({baseURL:origin.origin,storageState:option('--storage-state'),acceptDownloads:true,viewport:{width:1440,height:1000},reducedMotion:'reduce'});
 await context.route('**/api/**',async route=>{
  const req=route.request(),u=new URL(req.url()),p=u.pathname,method=req.method(),json=value=>route.fulfill({status:200,json:value});
  if(p==='/api/auth/me')return json({user:{id:101,name:'SAMPLE verifier',email:'sample@example.test',role:'OWNER',status:'ACTIVE',mustChangePassword:false},permissions:['*'],csrfToken:'SAMPLE-ONLY',mfa:{required:false,verified:true,enrolled:false}});
  if(p==='/api/v1/me/preferences')return json({data:{theme:'light',density:'comfortable',sidebarCollapsed:false,savedFilters:{}}});
  if(p==='/api/v1/me/badges')return json({data:{}});
  if(p==='/api/v1/notifications')return json({data:[]});
  if(['/api/tally/companies','/api/tally/read-companies'].includes(p))return json({data:[{id:company,name:'SAMPLE company',display_name:'SAMPLE company'}]});
  if(p==='/api/tally-write/banner')return json({data:{live:false}});
  if(p==='/api/v1/tally/visibility/freshness')return json({data:[]});
  if(p==='/api/crm/price-imports'&&method==='GET')return json({data:[]});
  if(p==='/api/crm/order-imports'&&method==='GET')return json({data:[]});
  if(p==='/api/crm/customers')return json({data:[],pagination:{page:1,pageSize:25,total:0,pages:0}});
  if(p==='/api/crm/price-imports/inspect')return json({data:{sheets:[],sourceRows:2,sourcePage:1,sourcePages:1,rows:[{number:1,cells:['Part','UOM','Price','MOQ','Discount'].map(text=>({text}))},{number:2,cells:['SAMPLE','NOS','1','1','0'].map(text=>({text}))}]}});
  if(p==='/api/crm/price-imports/preview')return json({data:{rows:[{sourceRow:2,partCode:'SAMPLE-UNKNOWN',uom:'NOS',unitPrice:'1',minQuantity:'1',discountPercent:'0',edition:'',level:'',issues:['Unknown product']}],validRows:0,invalidRows:1,canSave:false,fileSha256:'a'.repeat(64),previewFingerprint:'b'.repeat(64)}});
  if(p==='/api/crm/order-imports/preview')return json({data:{summary:{physicalRows:75,poRows:75,summaryRows:0,rowsNeedingReview:1},layouts:[{sheet:'Open PO',layout:'PO',physicalRows:75,summaryOnly:false}],fileSha256:'a'.repeat(64),rows:[],skipped:[]}});
  if(['/api/crm/price-imports/errors','/api/crm/order-imports/errors'].includes(p)){
   assert.equal(req.headers()['x-csrf-token'],'SAMPLE-ONLY');const body=req.postDataJSON();assert.ok(body.reason.length>=3);
   return route.fulfill({status:200,headers:{'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename="validation-errors.csv"'},body:csv});
  }
  report.unexpected.push(method+' '+p);return route.fulfill({status:404,json:{error:'Outside this browser fixture scope'}});
 });
 page=await context.newPage();page.setDefaultTimeout(20000);page.on('pageerror',e=>report.errors.push(e.message));
 const check=async(name,fn)=>{await fn();report.checks.push(name);console.log('PASS',name);};
 const download=async expected=>{const pending=page.waitForEvent('download');await page.getByRole('button',{name:'Download all validation errors',exact:true}).click();const file=await pending;assert.equal(file.suggestedFilename(),expected);const target=path.join(output,expected);await file.saveAs(target);assert.match(fs.readFileSync(target,'utf8'),/"76"/);};
 await page.goto('/items/price-imports');await page.getByLabel('Private price file').setInputFiles({name:'SAMPLE-prices.csv',mimeType:'text/csv',buffer:Buffer.from('Part,UOM,Price,MOQ,Discount\nSAMPLE,NOS,1,1,0')});await page.getByLabel('Source format',{exact:true}).selectOption('CSV');await page.getByRole('button',{name:'Inspect file',exact:true}).click();
 await page.getByLabel('Source line-discount units').selectOption('PERCENT');await page.getByLabel('First data row (source row number)').fill('2');await page.getByRole('textbox',{name:/^Review reason/}).fill('Fictional browser verification only');await page.getByRole('button',{name:'Preview all mapped rows',exact:true}).click();
 await check('Price import downloads the full validation report without saving a price list',()=>download('price-import-validation-errors.csv'));
 await check('Price validation preview fits mobile without page-level overflow',async()=>{await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({path:path.join(output,'price-errors-mobile.png'),fullPage:true});});
 await page.setViewportSize({width:1440,height:1000});await page.goto('/operations/order-imports');await page.locator('input[type=file]').setInputFiles({name:'SAMPLE-orders.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:priceWorkbookFixture([PO_HEADERS,['SAMPLE-PO','00010','SAMPLE','Sample source','10','11','Sample vendor','Immediate']])});await page.getByLabel('Workbook import reason').fill('Fictional browser verification only');await page.getByRole('button',{name:'Preview Excel',exact:true}).click();
 await check('PO/open-order preview downloads issues beyond its visible rows without importing',()=>download('order-import-validation-errors.csv'));
 await check('PO/open-order error report control fits mobile',async()=>{await page.setViewportSize({width:390,height:844});await page.getByRole('button',{name:'Download all validation errors',exact:true}).waitFor();assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({path:path.join(output,'order-errors-mobile.png'),fullPage:true});});
 assert.deepEqual(report.unexpected,[]);assert.deepEqual(report.errors,[]);report.passed=true;
}catch(error){report.failure=error.message;process.exitCode=1;if(page)await page.screenshot({path:path.join(output,'failure.png'),fullPage:true}).catch(()=>{});throw error;}finally{await browser?.close();fs.writeFileSync(path.join(output,'report.json'),JSON.stringify(report,null,2));}
