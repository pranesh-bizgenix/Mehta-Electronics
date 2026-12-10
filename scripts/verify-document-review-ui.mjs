import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {chromium} from 'playwright';

// Fully intercepted browser acceptance: no listener, database, SMTP or Make.
const out='verification-output/document-review-2026-12-09';await fs.mkdir(out,{recursive:true});
const draftId='11111111-1111-4111-8111-111111111111',attachmentId='22222222-2222-4222-8222-222222222222';
const pdf=await fs.readFile('verification-output/purchase-order-format/sample-po-igst.pdf');
const report={mode:'OFFLINE_SAMPLE_UI_NO_DATABASE_OR_EMAIL',checks:[],errors:[],writes:[]};
const browser=await chromium.launch({headless:true});
try{for(const width of [1440,390]){
 const context=await browser.newContext({baseURL:'http://127.0.0.1:3000',viewport:{width,height:950},acceptDownloads:true});
 const page=await context.newPage();page.on('pageerror',e=>report.errors.push(e.message));let added=false;
 const purchase={id:1,kind:'PO',number:'SAMPLE-PO/2026-27/000001',status:'APPROVED',version:1,created_by:2,payload:{vendorId:3,date:'2026-12-09',deliveryDate:'2026-12-20',billTo:'SAMPLE buyer address',shipTo:'SAMPLE warehouse',paymentTerms:'SAMPLE terms',freightPacking:'SAMPLE freight',signatory:'SAMPLE signatory',terms:'SAMPLE supplied terms. '.repeat(100),supplier:{name:'SAMPLE supplier',address:'SAMPLE supplier address',gstin:'Not supplied'},company:{name:'SAMPLE Mehta',address:'SAMPLE company address',gstin:'Not supplied',contact:'SAMPLE contact'},lines:Array.from({length:12},(_,i)=>({partCode:'SAMPLE-LONG-PRODUCT-CODE-'+i,description:'SAMPLE electrical component with a long specification for layout verification',make:'SAMPLE make',quantity:'2',uom:'NOS',hsn:'85362090',unitPrice:'100',discountPercent:'10',taxPercent:'18'})),totals:{cgst:'0.00',igst:'388.80',sgst:'0.00',total:'2548.80',roundOff:'0.00',subtotal:'2160.00'}}};
 const draft=()=>({id:draftId,status:added?'DRAFT':'APPROVED',category:'supplier_po',customerId:null,subject:'SAMPLE supplier PO email',body:'SAMPLE approved supplier purchase order. Review before sending.',recipients:['supplier@example.test'],cc:[],approved:!added,createdBy:2,updatedBy:2,createdAt:'2026-12-09T10:00:00Z',contentFingerprint:(added?'b':'a').repeat(64),documentContext:{purpose:'SUPPLIER_PO',department:'OPERATIONS',source_href:'/purchasing/purchase-orders?open=1',generation_status:'STANDARDIZED'},attachments:added?[{id:attachmentId,filename:'supporting.pdf',size:pdf.length,sha256:'c'.repeat(64)}]:[]});
 await context.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url()),pathname=url.pathname;
  if(url.protocol==='blob:')return route.continue();
  assert.equal(url.origin,'http://127.0.0.1:3000','Unexpected external request');
  if(pathname.startsWith('/_next/static/')){const root=path.resolve('apps/web/.next/static'),file=path.resolve(root,'.'+pathname.slice('/_next/static'.length));assert.ok(file.startsWith(root+path.sep));return route.fulfill({contentType:/\.(js|mjs)$/.test(file)?'application/javascript':file.endsWith('.css')?'text/css':'application/octet-stream',body:await fs.readFile(file)});}
  if(pathname.startsWith('/api/')){
   let body={data:[]};
   if(request.method()!=='GET'){
    const input=request.postDataJSON();report.writes.push({path:pathname,width});
    if(pathname.endsWith('/pdf'))return route.fulfill({contentType:'application/pdf',body:pdf});
    assert.equal(pathname,`/api/v1/messages/drafts/${draftId}/attachments`);assert.equal(input.filename,'supporting.pdf');assert.equal(input.expectedFingerprint,'a'.repeat(64));assert.equal(input.reason,'SAMPLE supporting evidence');assert.deepEqual(Buffer.from(input.base64,'base64'),pdf);added=true;body={data:{draftId,status:'DRAFT'}};
   }else if(pathname==='/api/auth/me')body={user:{id:1,name:'SAMPLE reviewer',email:'sample@example.test',role:'OWNER',status:'ACTIVE',mustChangePassword:false},permissions:['*'],csrfToken:'sample-ui-only',mfa:{required:false}};
   else if(pathname==='/api/v1/me/preferences')body={data:{theme:'light',density:'comfortable',sidebarCollapsed:false,savedFilters:{}}};
   else if(pathname==='/api/v1/me/badges')body={data:{}};
   else if(pathname==='/api/tally/read-companies')body={data:[]};
   else if(pathname==='/api/crm/purchase-documents/settings')body={data:{version:1,value:{documents:{PO:{create:'purchasing.read',approve:'purchasing.read',download:'purchasing.read',send:'purchasing.read',prefix:'SAMPLE',allowDraftDownload:false},RFQ:{create:'purchasing.read',approve:'purchasing.read',download:'purchasing.read',send:'purchasing.read',prefix:'SAMPLE',allowDraftDownload:false}}}}};
   else if(pathname==='/api/crm/purchase-documents/vendors')body={data:[]};
   else if(pathname==='/api/crm/purchase-documents')body={data:[purchase],pagination:{page:1,pageSize:25,total:1,pages:1}};
   else if(pathname==='/api/crm/purchase-documents/1')body={data:{...purchase,emailDrafts:[{id:draftId,subject:'SAMPLE supplier PO email',status:'DRAFT',created_at:'2026-12-09T10:00:00Z'}]}};
   else if(pathname==='/api/v1/messages/drafts')body={data:[draft()],pagination:{page:1,pageSize:25,total:1,pages:1}};
   else if(pathname===`/api/v1/messages/drafts/${draftId}`)body={data:{draft:draft(),passed:false,results:[{gate:'DOCUMENT_PACKAGE',passed:true,message:'SAMPLE package'},{gate:'WORKFLOW_SWITCH',passed:false,message:'SAMPLE sending disabled'}],attempts:[]}};
   return route.fulfill({contentType:'application/json',body:JSON.stringify(body)});
  }
  if(['/purchasing/purchase-orders','/purchasing/rfqs','/messages'].includes(pathname))return route.fulfill({contentType:'text/html',body:await fs.readFile('apps/web/.next/server/app'+pathname+'.html')});
  return route.fulfill({status:204,body:''});
 });
 await page.goto('/purchasing/purchase-orders');await page.getByText(purchase.number,{exact:true}).click();
 const dialog=page.getByRole('dialog').last();await dialog.getByRole('heading',{name:purchase.number,exact:true}).waitFor();
 assert.equal(await dialog.getByRole('button',{name:'Preview PDF',exact:true}).isDisabled(),true);
 await dialog.getByLabel('Reason for document action',{exact:false}).fill('SAMPLE PDF review');
 const footer=dialog.locator('.ds-modal-footer');assert.ok(await footer.isVisible());
 assert.equal(await footer.getByRole('button',{name:'Preview PDF',exact:true}).isEnabled(),true);
 assert.equal(await dialog.getByRole('button',{name:'Choose columns',exact:false}).count(),0);
 await dialog.getByRole('link',{name:'SAMPLE supplier PO email',exact:true}).waitFor();
 assert.equal(await dialog.getByRole('link',{name:'SAMPLE supplier PO email',exact:true}).getAttribute('href'),`/messages?draftId=${draftId}`);
 const box=await footer.boundingBox();await page.screenshot({path:`${out}/footer-${width}.png`,fullPage:true});assert.ok(box.y+box.height<=951&&box.y>=0,`Footer must remain in viewport: ${JSON.stringify(box)}`);
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 await page.screenshot({path:`${out}/purchase-order-${width}.png`,fullPage:true});
 await footer.getByRole('button',{name:'Preview PDF',exact:true}).click();
 const preview=page.getByRole('dialog').last();await preview.getByText('Page 1 of 1',{exact:true}).waitFor();
 await preview.locator('canvas').waitFor();await preview.getByText('Loading PDF preview…',{exact:true}).waitFor({state:'hidden'});
 const pixels=await preview.locator('canvas').evaluate(canvas=>{const bytes=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;let light=0,dark=0;for(let i=0;i<bytes.length;i+=16){if(bytes[i]>230&&bytes[i+1]>230&&bytes[i+2]>230)light++;else if(bytes[i]<160)dark++;}return {light,dark};});
 assert.ok(pixels.light>1000&&pixels.dark>20,'PDF must contain a visible page and printed content');
 const downloaded=page.waitForEvent('download');await preview.getByRole('link',{name:'Save PDF copy'}).click();assert.deepEqual(await fs.readFile(await (await downloaded).path()),pdf);
 await page.screenshot({path:`${out}/pdf-preview-${width}.png`,fullPage:true});
 report.checks.push(`Supplier document footer, unbroken identifiers, linked draft and visible PDF/download at ${width}px`);
 await page.goto(`/messages?draftId=${draftId}`);await page.getByRole('heading',{name:'SAMPLE supplier PO email',exact:true}).waitFor();
 const drawer=page.getByRole('dialog').last();await drawer.getByText('Attach a supporting PDF manually',{exact:true}).click();
 await drawer.getByLabel('Supporting PDF',{exact:true}).setInputFiles({name:'supporting.pdf',mimeType:'application/pdf',buffer:pdf});
 await drawer.getByLabel('Attachment reason',{exact:false}).fill('SAMPLE supporting evidence');
 await drawer.getByRole('button',{name:'Attach PDF and request re-approval'}).click();
 await drawer.getByText('supporting.pdf',{exact:true}).waitFor();assert.equal(added,true);
 assert.equal(await drawer.getByRole('button',{name:'Send',exact:true}).isDisabled(),true);
 await page.screenshot({path:`${out}/manual-attachment-${width}.png`,fullPage:true});
 report.checks.push(`Manual PDF upload appears in the draft and never sends at ${width}px`);
 purchase.status='CANCELLED';await page.goto('/purchasing/purchase-orders');await page.getByText(purchase.number,{exact:true}).click();
 const cancelled=page.getByRole('dialog').last();await cancelled.getByRole('heading',{name:purchase.number,exact:true}).waitFor();
 assert.equal(await cancelled.getByRole('button',{name:'Preview PDF',exact:true}).count(),0);assert.equal(await cancelled.getByRole('button',{name:'Download PDF',exact:true}).count(),0);
 report.checks.push(`Cancelled supplier documents expose no PDF or sending action at ${width}px`);
 purchase.status='APPROVED';purchase.kind='RFQ';purchase.number='SAMPLE-RFQ/2026-27/000001';
 await page.goto('/purchasing/rfqs');await page.getByText(purchase.number,{exact:true}).click();
 const rfq=page.getByRole('dialog').last();await rfq.getByRole('heading',{name:purchase.number,exact:true}).waitFor();
 assert.equal(await rfq.getByRole('link',{name:'Prepare email draft',exact:true}).getAttribute('href'),'/messages?mailPurpose=SUPPLIER_RFQ&recordId=1');
 await rfq.getByRole('link',{name:'SAMPLE supplier PO email',exact:true}).waitFor();
 report.checks.push(`Vendor RFQ retains its own document type and source-linked outbound history at ${width}px`);
 await context.close();
 }
 assert.deepEqual(report.errors,[]);report.status='PASS';
}finally{await browser.close();await fs.writeFile(`${out}/report.json`,JSON.stringify(report,null,2));console.log(JSON.stringify(report));}
