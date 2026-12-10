import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import Ajv from 'ajv-draft-04';
import {chromium} from 'playwright';
import {buildDocumentation,postmanArtifacts} from '../scripts/generate-api-docs.mjs';
import {root,discoverRoutes} from '../scripts/api-docs/registry.mjs';
import {assertReviewedSources,reviewedSourceFingerprints} from '../scripts/api-docs/reviewed-contracts.mjs';
import {calculateQuotation} from '../public/quotation-math.js';
import {quotationRequest,quotationLineRequest} from '../public/quotation-request.js';

let pack,postman;
test.before(async()=>{pack=await buildDocumentation();postman=postmanArtifacts(pack.spec,pack.inventory);});
const operation=(method,p)=>pack.spec.paths[p]?.[method];

test('manual draft PDF upload documents its exact fields and optimistic approval binding',()=>{
 const op=operation('post','/api/v1/messages/drafts/{id}/attachments');
 assert.equal(op.requestBody.required,true);
 const body=op.requestBody.content['application/json'].schema;
 assert.deepEqual(body.required,['filename','base64','reason','expectedFingerprint']);
 assert.equal(body.additionalProperties,false);assert.equal(body.properties.base64.maxLength,2796204);
 assert.equal(body.properties.expectedFingerprint.pattern,'^[a-f0-9]{64}$');
});

test('stock booking and receipt reconciliation document retry identity and their distinct permissions',()=>{
 const booking=operation('post','/api/crm/orders/{id}/stock-booking'),receipt=operation('post','/api/crm/warehouse/lots/{id}/reconcile-source');
 for(const op of [booking,receipt]){assert.ok(op.requestBody.content['application/json'].schema.required.includes('requestKey'));assert.equal(op['x-request-contract-coverage'],'reviewed-core-contract');}
 assert.deepEqual(booking.requestBody.content['application/json'].schema.properties.mode.enum,['BOOK_AVAILABLE','WAIT_COMPLETE']);
 assert.equal(receipt.requestBody.content['application/json'].schema.properties.voucherLineIndex.minimum,0);
 assert.ok(operation('get','/api/crm/orders/{id}/stock-booking'));
});

test('every composed route, alias and special machine dispatch is represented once',async()=>{
  const registered=await discoverRoutes(),ids=new Set(pack.inventory.map(r=>r.method+' '+r.path));
  for(const r of registered)assert.ok(ids.has(r.method+' '+r.pattern),r.pattern);
  assert.equal(ids.size,pack.inventory.length);assert.equal(pack.coverage.machineDispatchOperations,7);
  assert.equal(pack.coverage.shadowedRoutes.length,0);
  assert.equal(new Set(pack.inventory.map(r=>r.operationId)).size,ids.size);
  assert.equal(postman.collection.item.flatMap(f=>f.item).length,ids.size);
});

test('actual task validators retain required, optional, nullable, range and UUID metadata',()=>{
  const task=operation('post','/api/v1/tasks').requestBody.content['application/json'].schema;
  assert.ok(task.required.includes('title'));assert.ok(!task.required.includes('ownerUserId'));
  assert.equal(task.properties.title.maxLength,200);assert.equal(task.properties.backupUserId.nullable,true);
  const detail=operation('get','/api/v1/tasks/{id}');
  assert.equal(detail.parameters.find(p=>p.name==='id').schema.format,'uuid');
  assert.equal(operation('get','/api/v1/tasks').parameters.find(p=>p.name==='scope').schema.default,'mine');
});

test('identical wrapper functions retain their actual registration file',()=>{
  const packing=operation('post','/api/crm/warehouse/orders/{id}/packing/pdf');
  assert.equal(packing['x-source'].file,'src/modules/warehouse/routes.js');
  const customer=operation('post','/api/crm/customers');assert.equal(customer['x-source'].file,'src/crm-module-routes.js');
  assert.equal(operation('get','/api/v1/tasks/{id}')['x-source'].file,'src/modules/tasks/task-controller.js');
});

test('reviewed customer create and patch contracts preserve requiredness and contact replacement warnings',()=>{
  const create=operation('post','/api/crm/customers'),patch=operation('patch','/api/crm/customers/{id}');
  const body=create.requestBody.content['application/json'].schema;
  assert.deepEqual(body.required,['name','creditLimit','creditDays','ownerId']);
  assert.deepEqual(patch.requestBody.content['application/json'].schema.required,['reason']);
  assert.ok(body.properties.contacts.description.includes('[] archives all'));
  assert.ok(create.responses['201']);assert.equal(create.responses['200'],undefined);
  assert.ok(patch.responses['200']);assert.equal(create['x-request-contract-coverage'],'reviewed-core-contract');
  assert.deepEqual(Object.keys(patch.requestBody.content['application/json'].example),['reason']);
  assert.equal(Object.hasOwn(create.requestBody.content['application/json'].example,'contacts'),false);
});

test('quotation and order documentation distinguishes complete revisions and approval stage/state requirements',()=>{
  const quote=operation('put','/api/crm/quotations/{id}'),order=operation('put','/api/crm/orders/{id}');
  for(const op of [quote,order])assert.ok(op.requestBody.content['application/json'].schema.required.includes('version'));
  const action=operation('post','/api/crm/quotations/{id}/actions');
  assert.ok(action.description.includes('does not itself perform SMTP'));
  assert.equal(action.requestBody.content['application/json'].schema.properties.stageId.format,'uuid');
  const approve=operation('post','/api/crm/orders/{id}/actions');
  assert.deepEqual(approve.requestBody.content['application/json'].schema.properties.action.enum,['VERIFY','APPROVE','CANCEL']);
  assert.ok(approve.description.includes('different from its creator'));
});

test('documented quotation decimals and request details agree with the actual pure validators',()=>{
  const op=operation('post','/api/crm/quotations'),line=op.requestBody.content['application/json'].schema.properties.lines.items;
  const ajv=new Ajv({strict:false,validateFormats:false}),validate=ajv.compile(line);
  const valid={itemId:1,quantity:'2',unitPrice:'100',discountPercent:'0',taxPercent:'18'};
  assert.equal(validate(valid),true);assert.equal(calculateQuotation([valid],'33','33').total,'236.00');
  for(const quantity of ['0','0.000000','-2','1e3'])assert.equal(validate({...valid,quantity}),false,quantity);
  assert.equal(line.properties.discountPercent['x-decimal-maximum'],'100');
  assert.throws(()=>calculateQuotation([{...valid,discountPercent:'101'}],'33','33'));
  assert.throws(()=>quotationRequest({quantityConfirmed:'yes'}));
  assert.throws(()=>quotationLineRequest({availability:'Available'},'2000-01-02'));
});

test('original document uploads describe JSON, canonical base64, size and optimistic version',()=>{
  const op=operation('post','/api/crm/orders/{id}/po-original'),body=op.requestBody.content['application/json'].schema;
  assert.deepEqual(body.required,['name','base64','version','reason']);
  assert.equal(body.properties.base64.maxLength,13981016);assert.equal(body.properties.base64.format,'byte');
  assert.ok(op.description.includes('not multipart/form-data'));assert.ok(op.responses['201']);
  assert.ok(body.properties.base64.description.includes('signature'));
});

test('reviewed source drift blocks generation rather than silently preserving stale contract claims',()=>{
  const key='src/sales-orders.js',previous=reviewedSourceFingerprints[key];
  try{reviewedSourceFingerprints[key]='0'.repeat(64);assert.throws(assertReviewedSources,/Reviewed API contract source changed/);}
  finally{reviewedSourceFingerprints[key]=previous;}
  assert.doesNotThrow(assertReviewedSources);
});

test('staff session, CSRF, normal MFA, automation scopes and connector credentials remain separate',()=>{
  const task=operation('post','/api/v1/tasks');assert.deepEqual(task.security,[{StaffSession:[]}]);
  assert.ok(task.parameters.some(p=>p.$ref==='#/components/parameters/CsrfToken'));
  assert.equal(task['x-permission'],'tasks.write');
  assert.deepEqual(operation('post','/api/auth/login').security,[]);
  assert.equal(operation('post','/api/v1/auth/verify-otp')['x-mfa-exempt'],true);
  const intake=operation('post','/api/v1/automation/intake');
  assert.deepEqual(intake.security,[{AutomationBearer:[]}]);assert.equal(intake['x-machine-scope'],'automation.write.intake');
  assert.equal(intake.parameters.find(p=>p.name==='companyId').required,true);
  assert.deepEqual(operation('get','/api/connectors/company-config').security[0],{ConnectorBearer:[]});
});

test('flagged endpoints and compatibility aliases are explicit without enabling anything',()=>{
  assert.equal(pack.coverage.featureFlaggedOperations,7);
  assert.equal(operation('get','/api/v1/email-automation/dashboard')['x-feature-flag'],'EMAIL_AUTOMATION_ENABLED');
  assert.ok(operation('get','/api/tally/retained/payloads/{id}'));
  assert.ok(operation('get','/api/v1/tally/retained/payloads/{id}'));
});

test('non-forwarded legacy Tally aliases point to canonical API routes',()=>{
  const legacy=pack.inventory.filter(r=>r.legacyAlias);assert.equal(legacy.length,11);
  for(const r of legacy){const op=operation(r.method.toLowerCase(),r.path);assert.equal(op.deprecated,true);assert.ok(operation(r.method.toLowerCase(),r.canonicalPath));assert.ok(op.description.includes('REGISTERED LEGACY ALIAS'));}
});

test('all four departmental intake payloads reuse their existing contracts',()=>{
  for(const p of ['/api/v1/automation/intake','/api/v1/automation/operations-intake','/api/v1/automation/accounts-intake','/api/v1/automation/customer-support/intake']){
    const op=operation('post',p);assert.equal(op['x-request-contract-coverage'],'existing-openapi-contract');
    assert.ok(op.requestBody.content['application/json'].schema.required.length);
    assert.ok(op.responses['201'].content['application/json'].schema.properties.data);
  }
  const sales=operation('post','/api/v1/automation/intake').requestBody.content['application/json'].schema;
  assert.ok(sales.properties.header.properties.poNumber);assert.ok(sales.properties.items.items.properties.quantity);
});

test('Postman collection validates against the unchanged official v2.1 schema offline',()=>{
  assert.equal(postman.collection.info.name,'mehta control');
  const schema=JSON.parse(fs.readFileSync(path.join(root,'test/fixtures/api/postman-collection-v2.1.schema.json'),'utf8'));
  const ajv=new Ajv({strict:false,allErrors:true,validateFormats:false});const validate=ajv.compile(schema);
  assert.ok(validate(postman.collection),JSON.stringify(validate.errors));
});

test('binary PDF and dynamic photo responses are not represented as JSON',()=>{
  const pdf=operation('get','/api/crm/quotations/{id}/pdf');
  assert.ok(pdf.responses['200'].content['application/pdf']);
  const photo=operation('get','/api/crm/logistics/evidence/{id}/photo');
  assert.equal(photo.responses['200'].content['*/*'].schema.format,'binary');
});

test('write scripts fail closed by default and require a separate external-action opt-in',()=>{
  const requests=postman.collection.item.flatMap(f=>f.item);
  const check=(name,flags)=>{const item=requests.find(r=>r.name===name);assert.ok(item,name);let skipped=false;const sandbox={pm:{environment:{get:k=>flags[k]},execution:{skipRequest:()=>{skipped=true;}},request:{url:{update(){throw Error('Unexpected fallback');}}}}};vm.runInNewContext(item.event.find(e=>e.listen==='prerequest').script.exec.join('\n'),sandbox);return skipped;};
  assert.equal(check('POST /api/v1/tasks',{}),true);
  assert.equal(check('POST /api/v1/tasks',{allowWrites:'true'}),false);
  assert.equal(check('POST /api/v1/automation/intake',{allowWrites:'true'}),true);
  assert.equal(check('POST /api/v1/automation/intake',{allowWrites:'true',allowExternalActions:'true'}),false);
  assert.equal(check('POST /api/crm/customers/:id/onboarding-decision',{allowWrites:'true'}),true);
  assert.equal(check('POST /api/auth/login',{}),false);
  assert.equal(check('GET /api/v1/tasks',{}),false);
});

test('minimal sales intake example preserves the object body and its required deduplication branch',()=>{
  const op=operation('post','/api/v1/automation/intake'),body=op.requestBody.content['application/json'].example;
  assert.ok(body&&typeof body==='object');assert.ok(Object.hasOwn(body,'eventId'));assert.ok(Object.hasOwn(body,'source'));
  const ajv=new Ajv({strict:false,validateFormats:false}),validate=ajv.compile(op.requestBody.content['application/json'].schema);
  assert.ok(validate(body),JSON.stringify(validate.errors));
});

test('OpenAPI conversion preserves nullable unions and nullable enums for intake fields',()=>{
  const header=operation('post','/api/v1/automation/intake').requestBody.content['application/json'].schema.properties.header;
  const ajv=new Ajv({strict:false,validateFormats:false}),address=ajv.compile(header.properties.billingAddress),supply=ajv.compile(header.properties.supplyType);
  assert.equal(address(null),true);assert.equal(address('Sample address'),true);assert.equal(address({line1:'Sample address'}),true);assert.equal(address(42),false);
  assert.equal(supply(null),true);assert.equal(supply('DOMESTIC_STANDARD'),true);assert.equal(supply('UNKNOWN_TEST_SUPPLY'),false);
});

test('environment secrets remain blank and source documentation never embeds saved credentials',()=>{
  for(const v of postman.environment.values.filter(v=>/token|password|loginEmail|mfaCode/i.test(v.key)))assert.equal(v.value,'',v.key);
  const text=JSON.stringify({spec:pack.spec,...postman});
  for(const forbidden of ['owner@test.local','@gmail.com','cdsvc.','ghp_','github_pat_'])assert.equal(text.includes(forbidden),false,forbidden);
  assert.equal(postman.environment.values.find(v=>v.key==='allowWrites').value,'false');
});

test('undeclared legacy contracts remain labelled instead of acquiring invented fields',()=>{
  assert.ok(pack.inventory.some(r=>r.bodyCoverage==='unspecified'));
  const unknown=pack.inventory.find(r=>r.responseCoverage==='unspecified');
  const op=operation(unknown.method.toLowerCase(),unknown.path.replace(/:([A-Za-z][A-Za-z0-9_]*)/g,'{$1}'));
  assert.deepEqual(op.responses[Object.keys(op.responses).find(k=>k!=='default')].content['application/json'].schema,{});
  assert.ok(pack.coverage.limits.some(s=>s.includes('not a claim')));
});

test('generated artifacts are reproducible and the staleness command passes',()=>{
  execFileSync(process.execPath,['scripts/generate-api-docs.mjs','--check'],{cwd:root,stdio:'pipe',windowsHide:true});
});

test('capture hooks cannot pollute the parent application module or validator',async()=>{
  const {createApp}=await import('../src/app.js'),{s}=await import('../src/core/schema.js');
  assert.ok(createApp.toString().includes('return handle;'));
  assert.equal(s.string().__apiDocumentation,undefined);
});

test('offline reference searches, expands, downloads and fits desktop/mobile without API traffic',async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const ctx=await browser.newContext({acceptDownloads:true,viewport:{width:1440,height:1000}}),page=await ctx.newPage(),errors=[],network=[];
    page.on('pageerror',e=>errors.push(e.message));
    await ctx.route(/https?:\/\//,r=>{network.push(r.request().url());return r.abort();});
    await page.goto(pathToFileURL(path.join(root,'docs/api/index.html')).href);
    await page.getByRole('heading',{name:'Backend API collection',exact:true}).waitFor();
    assert.equal(await page.locator('details.operation').count(),pack.inventory.length);
    await page.getByRole('searchbox').fill('/api/v1/tasks');
    const op=operation('post','/api/v1/tasks'),card=page.locator('#'+op.operationId);
    await card.locator('summary').first().click();await card.getByRole('heading',{name:'Request schema',exact:true}).waitFor();
    assert.ok((await card.innerText()).includes('tasks.write'));
    await page.setViewportSize({width:390,height:900});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
    await page.getByRole('searchbox').fill('NO_SUCH_OPERATION_XYZ');await page.getByText('No matching endpoints.',{exact:false}).waitFor();
    const pending=page.waitForEvent('download');await page.getByRole('link',{name:'Postman collection',exact:true}).click();const download=await pending;
    assert.equal(download.suggestedFilename(),'Mehta-ControlDesk.postman_collection.json');
    const downloaded=JSON.parse(fs.readFileSync(await download.path(),'utf8'));
    assert.deepEqual(downloaded,postman.collection);
    assert.deepEqual(network,[]);assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
