import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createControlDeskServer} from '../src/controldesk-server.js';

// Every API call is intercepted. These fictional records never reach RDS or Make.
const company='00000000-0000-4000-8000-000000000063',id='00000000-0000-4000-8000-000000000903',invoiceId='00000000-0000-4000-8000-000000000904',now=new Date().toISOString();
const deployed=process.argv.includes('--candidate'),baseURL=deployed?process.env.CRM_RELEASE_URL:'http://127.0.0.1:3000';
if(process.argv.slice(2).some(a=>a!=='--candidate')||deployed&&(!baseURL||!/^https:\/\/mehta-controldesk-[a-z0-9]+-umang-ratanis-projects\.vercel\.app$/.test(baseURL)))throw Error('Use the existing localhost or an explicit ControlDesk candidate origin.');
let bypass='';
if(deployed){const bytes=await fs.readFile('.vercel/acceptance/project-before-git-push.private.json'),meta=JSON.parse((bytes[0]===255&&bytes[1]===254?bytes.toString('utf16le'):bytes.toString('utf8')).replace(/^\uFEFF/,''));bypass=Object.keys(meta.protectionBypass??{})[0]||'';assert.ok(bypass);}
const report={mode:'Browser-only intercepted fixtures including review submissions; no database, provider or mailbox activity. Unintercepted local-client requests are refused with 503, never processed.',checks:[],errors:[],unexpected:[],refusedLocalRequests:[]},out='verification-output/meheta-prefill';
let app,browser,current;
const pagination={page:1,pageSize:25,total:1,pages:1};
function fixture(flow,index){
 const name='SAMPLE AUTOFILL '+index,reason='SAMPLE customer reports an overheated component '+index;
 if(flow==='SALES'){
  const header={buyerName:name,supplierName:'SAMPLE supplier',poNumber:'SAMPLE-PO-'+index,poDate:'2026-11-30',billingAddress:{text:'SAMPLE billing address'},deliveryAddress:{text:'SAMPLE delivery address'},gstin:'33AAAAA1234A1Z5',contactPerson:'SAMPLE contact',email:'customer@example.test',phone:'9000000000',totalPoValue:'118',deliveryDate:'2026-12-10',paymentTerms:'SAMPLE 30 days',otherTerms:'SAMPLE customer terms',requirementSummary:'SAMPLE requirement '+index,placeOfSupply:'33',validUntil:'2026-12-12',supplyType:'DOMESTIC_STANDARD',customerId:1,quotationId:null};
  const line={lineId:'1',itemId:1,description:'SAMPLE component',productCode:'SAMPLE-PART',hsn:'8536',quantity:'1',uom:'Nos',unitPrice:'100',discount:{kind:'PERCENT',value:'0'},gstRate:'18',taxableAmount:'100',terms:null,deliverySchedules:[]};
  return {id,company_id:company,message_type:['CUSTOMER_PO','QUOTATION_REQUEST','LEAD_ENQUIRY'][index%3],status:'NEEDS_REVIEW',version:1,classification:'EXISTING',relationship:'EXISTING',tier:{state:'NOT_CONFIGURED',tier:null,count:null},assigned_to:201,assigned_name:'SAMPLE owner',customer_id:1,customer_po_id:null,enquiry_id:null,quotation_id:null,sales_order_id:null,buyer_name:name,po_number:header.poNumber,source_received_at:now,received_at:now,mailbox:'sample@example.test',message_id:'SAMPLE',source_system:'SAMPLE',original_payload:{sample:true},normalized:{header,items:[line],source:{originalText:reason},provenance:{extractor:'SAMPLE',version:'1',reference:'SAMPLE'}},resolutions:{},blockers:['SOURCE_REVIEW'],events:[],documents:[],timing:{timezone:'Asia/Kolkata',sla:'NOT_CONFIGURED',kpi:'NOT_CONFIGURED',elapsedSeconds:null,firstAssignedAt:null,firstResponseAt:null}};
 }
 if(flow==='OPERATIONS')return {id,kind:index%2?'STOCK':'PROCUREMENT',status:'NEEDS_REVIEW',version:1,subject:name,summary:reason,customer_id:1,sales_order_id:null,purchase_request_id:null,assigned_to:201,reviewed_by:null,created_at:now,source:{sender:'sample@example.test',subject:name,summary:reason,body:reason,action:'NOT_APPLICABLE',poNumbers:['SAMPLE-PO'],items:[{lineId:'1',productCode:'SAMPLE-PART',description:'SAMPLE component',quantity:'2.000001',uom:'Nos'}],changes:[],warnings:[],sourceArchive:null},proposedItems:[{lineId:'1',itemId:1,quantity:'2.000001',uom:'Nos'}],resolutions:{},blockers:['Check source'],order:null,events:[]};
 if(flow==='ACCOUNTS')return {id,category:['PAYMENT_CLAIM','CREDIT_NOTE','DUE_PAYMENT'][index%3],status:'NEEDS_REVIEW',version:1,subject:name,sender:'sample@example.test',summary:reason,customer_id:1,invoice_document_id:null,finance_operation_id:null,assigned_to:201,reviewed_by:null,source:{emailId:id,providerMessageId:'SAMPLE',sender:'sample@example.test',subject:name,body:reason,summary:reason,invoiceNumbers:['SAMPLE-INV'],poNumbers:[],paymentReferences:index%2?['SAMPLE-BANK']:['BANK-A','BANK-B'],claimedAmount:'123.45',adjustmentAmount:'9.10',statedDueAmount:'456.78',currency:'INR',paymentDate:'2026-11-30',statedDueDate:'2026-12-10',reminderRequest:null,requestReason:reason,warnings:[],sourceArchive:null},resolutions:{},blockers:['Review source and invoice'],invoice:null,operation:null,events:[]};
 return {id,category:'PRODUCT_SUPPORT',status:'REVIEWED',version:1,revision:1,source:{subject:name,sender:'sample@example.test',body:reason,attachments:[],archive:{bucket:'sample-bucket',key:'SAMPLE'}},customer_id:1,invoice_document_id:invoiceId,assigned_to:201,backup_owner_id:202,reviewed_by:201,resolutions:{sourceChecked:true},reviewedInvoice:{id:invoiceId,number:'SAMPLE-INV-'+index,date:'2026-11-10'},linked:[],assessment:{status:'POLICY_UNCONFIRMED',months:null,note:'SAMPLE policy review needed'},blockers:[],replyNote:'SAMPLE only',payload:{intent:{action:'REQUEST_WARRANTY',summary:reason},request:{issueDescription:reason,productCodes:['SAMPLE-PART'],serialNumbers:['SAMPLE-SERIAL-'+index],invoiceNumbers:['SAMPLE-INV-'+index]},products:[{partCode:'SAMPLE-PART',description:'SAMPLE component',matchStatus:'EXACT',itemId:1}],invoice:{attachmentStatus:'MISSING',verification:{status:'UNVERIFIED',discrepancies:[]}},reviewReasons:[],replies:{acknowledgement:{status:'NOT_SENT',text:null},answer:{status:'NOT_SENT',text:null}}},events:[]};
}
try{
 if(!deployed){app=await createControlDeskServer({port:3000,api:(req,res)=>{report.refusedLocalRequests.push(new URL(req.url,'http://localhost').pathname);res.writeHead(503);res.end();}});await new Promise((resolve,reject)=>{app.server.once('error',reject);app.server.listen(3000,'127.0.0.1',resolve);});}
 browser=await chromium.launch({channel:'chrome',headless:true});const context=await browser.newContext({baseURL,viewport:{width:1440,height:1000}});
 if(deployed)await context.route('**/*',route=>{const req=route.request(),headers={...req.headers()};if(new URL(req.url()).origin===baseURL)headers['x-vercel-protection-bypass']=bypass;else delete headers['x-vercel-protection-bypass'];return route.continue({headers});});
 await context.route('**/api/**',route=>{
  const req=route.request(),url=new URL(req.url()),p=url.pathname,json=value=>route.fulfill({json:value});
  if(req.method()==='POST'&&['/api/crm/sales-intake','/api/crm/operations-intake','/api/crm/accounts-intake','/api/crm/support-intake'].some(root=>p===root+'/'+id+'/review')){
   const body=req.postDataJSON();assert.equal(body.reason,'SAMPLE human-entered review');assert.equal(body.version,current.version);assert.ok(req.headers()['x-csrf-token']);
   assert.equal(body.approved,undefined);
   if(p.includes('/sales-intake/')){assert.equal(body.resolutions.header.requirementSummary,current.normalized.header.requirementSummary);assert.equal(body.resolutions.items[0].quantity,'1');current.resolutions=body.resolutions;}
   else if(p.includes('/operations-intake/')){assert.equal(body.items[0].itemId,1);assert.equal(body.items[0].quantity,'2.000001');assert.equal(body.sourceChecked,true);current.resolutions={sourceChecked:true,items:body.items};}
   else if(p.includes('/accounts-intake/')){assert.equal(body.financialSourceChecked,false);const expected=current.category==='CREDIT_NOTE'?'9.10':current.category==='PAYMENT_CLAIM'?'123.45':'456.78';assert.equal(body.amount,expected);assert.equal(body.sourceChecked,true);current.resolutions=body;}
   else {assert.equal(body.sourceChecked,true);assert.equal(body.customerId,1);assert.equal(body.invoiceId,invoiceId);current.resolutions={sourceChecked:true,notes:body.notes};}
   current={...current,version:current.version+1};return json({data:current});
  }
  if(req.method()!=='GET'){report.unexpected.push(req.method()+' '+p);return route.abort();}
  if(p==='/api/auth/me')return json({user:{id:201,name:'SAMPLE owner',email:'sample@example.test',role:'OWNER',status:'ACTIVE',mustChangePassword:false},permissions:['*'],csrfToken:'SAMPLE',mfa:{required:false,verified:true,enrolled:false}});
  if(p==='/api/v1/me/preferences')return json({data:{theme:'light',density:'comfortable',sidebarCollapsed:false,savedFilters:{}}});
  if(p==='/api/tally/read-companies')return json({data:[{id:company,name:'SAMPLE company',display_name:'SAMPLE company'}]});
  if(p==='/api/tally-write/banner')return json({data:{live:false}});
  if(p==='/api/v1/me/badges')return json({data:{}});
  if(['/api/v1/tally/visibility/freshness','/api/v1/notifications','/api/crm/quotation-price-levels'].includes(p))return json({data:[]});
  if(p==='/api/crm/owners'||p==='/api/crm/accounts-intake/staff')return json({data:[{id:201,name:'SAMPLE owner'},{id:202,name:'SAMPLE backup'}]});
  if(p==='/api/crm/support-intake/options')return json({data:{staff:[{id:201,name:'SAMPLE owner'}],customers:[{id:1,name:'SAMPLE customer'}],invoices:[{id:invoiceId,number:current.reviewedInvoice?.number??'SAMPLE-INV'}]}});
  if(p==='/api/crm/sales-intake/metrics')return json({data:{state:'NOT_CONFIGURED',score:null}});
  for(const root of ['/api/crm/sales-intake','/api/crm/operations-intake','/api/crm/accounts-intake','/api/crm/support-intake']){
   if(p===root)return json({data:[current],pagination,ingestionEnabled:false});
   if(p===root+'/'+id)return json({data:current});
  }
  return json({data:[]});
 });
 const page=await context.newPage();page.on('pageerror',e=>report.errors.push(e.message));page.setDefaultTimeout(20000);
 for(const flow of ['SALES','OPERATIONS','ACCOUNTS','SUPPORT'])for(let i=1;i<=10;i++){
  current=fixture(flow,i);await page.setViewportSize({width:i%2?1440:390,height:1000});
  const path={SALES:'/incoming-requests',OPERATIONS:'/operations/requests?kind='+current.kind,ACCOUNTS:'/accounts/incoming',SUPPORT:'/support/incoming'}[flow];
  await page.goto(path+(path.includes('?')?'&':'?')+(flow==='OPERATIONS'?'operationRequestId=':'requestId=')+id);const drawer=page.getByRole('dialog');await drawer.waitFor();
  if(flow==='SALES'){
   assert.equal(await drawer.getByLabel('Buyer / company name',{exact:true}).inputValue(),current.normalized.header.buyerName);
   assert.equal(await drawer.getByLabel('Customer requirement summary',{exact:true}).inputValue(),current.normalized.header.requirementSummary);
   assert.equal(await drawer.getByLabel('Requested payment terms',{exact:true}).inputValue(),'SAMPLE 30 days');
  }else if(flow==='OPERATIONS'){
   assert.equal(await drawer.getByLabel('Matched product 1',{exact:true}).inputValue(),'Product #1');
   assert.equal(await drawer.getByLabel('Requested quantity 1',{exact:true}).inputValue(),'2.000001');
   assert.equal(await drawer.getByLabel('Decision reason',{exact:true}).inputValue(),'');
  }else if(flow==='ACCOUNTS'){
   const amount=current.category==='CREDIT_NOTE'?'9.10':current.category==='PAYMENT_CLAIM'?'123.45':'456.78';
   assert.equal(await drawer.getByLabel('Verified amount (not automatically confirmed from the email)',{exact:true}).inputValue(),amount);
   assert.equal(await drawer.getByLabel('Verified payment reference',{exact:true}).inputValue(),i%2?'SAMPLE-BANK':'');
   assert.equal(await drawer.getByLabel('I verified financial values against authoritative records; email amounts alone are insufficient',{exact:true}).isChecked(),false);
  }else{
   assert.equal(await drawer.getByLabel('Complaint details',{exact:true}).inputValue(),current.payload.request.issueDescription);
   await drawer.getByLabel('Complaint details',{exact:true}).fill('SAMPLE unsaved correction');
   await drawer.getByLabel('Create linked case',{exact:true}).selectOption('WARRANTY');
   assert.equal(await drawer.getByLabel('Reviewed invoice date (YYYY-MM-DD)',{exact:true}).inputValue(),'2026-11-10');
   await drawer.getByLabel('Create linked case',{exact:true}).selectOption('RETURN');
   assert.equal(await drawer.getByLabel('Product / part code',{exact:true}).inputValue(),'SAMPLE-PART');
   assert.equal(await drawer.getByLabel('Return quantity',{exact:true}).inputValue(),'');
   await drawer.getByLabel('Create linked case',{exact:true}).selectOption('SUPPORT');
   assert.equal(await drawer.getByLabel('Complaint details',{exact:true}).inputValue(),'SAMPLE unsaved correction');
  }
  const reasonLabel={SALES:'Review reason',OPERATIONS:'Review reason',ACCOUNTS:'Accounts review reason',SUPPORT:'Support review reason'}[flow];
  await drawer.getByLabel(reasonLabel,{exact:true}).fill('SAMPLE human-entered review');
  if(flow==='OPERATIONS')await drawer.getByLabel('I checked the original source, requested changes and extraction warnings',{exact:true}).check();
  if(flow==='ACCOUNTS')await drawer.getByLabel('I checked the original email, references and extraction warnings',{exact:true}).check();
  const saveLabel={SALES:'Save review and prepare eligible draft',OPERATIONS:'Save Operations review',ACCOUNTS:'Save Accounts review',SUPPORT:'Save Support review'}[flow];
  const before=current.version;
  await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname.endsWith('/'+id+'/review')),drawer.getByRole('button',{name:saveLabel,exact:true}).click()]);
  assert.equal(current.version,before+1);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
  report.checks.push(flow+' '+i+' prefilled facts, explicit review submission, CSRF and responsive form');console.log('PASS',flow,i);
 }
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.unexpected,[]);report.passed=true;
}catch(error){report.error=String(error.message).replaceAll(bypass||'__NO_PRIVATE_VALUE__','[private]').slice(0,1000);process.exitCode=1;console.error(report.error);}
finally{await browser?.close();await app?.close();await fs.mkdir(out,{recursive:true});await fs.writeFile(out+(deployed?'/candidate-ui-report.json':'/ui-report.json'),JSON.stringify({...report,origin:baseURL},null,2));console.log(JSON.stringify({passed:report.passed??false,checks:report.checks.length,error:report.error}));}
