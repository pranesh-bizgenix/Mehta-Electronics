import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {withAuthorizedRdsRollbackVerification} from '../test-support/transaction.js';
import {createApp} from '../src/app.js';
import {getConfig} from '../src/config.js';
import {tokenDigest} from '../src/security.js';
import {testFetch} from '../test-support/http-client.js';
import {priceWorkbookFixture} from '../test-support/xlsx-fixture.js';
import {PO_HEADERS} from '../src/modules/order-imports/domain.js';

const tag='ZZTEST_ERRORS_'+randomUUID();let checks=0;
await withAuthorizedRdsRollbackVerification(async db=>{
 const app=createApp({db,config:getConfig({mfaEnabled:false,localReviewAccess:false,schedulerEnabled:false}),sendMailImpl:async()=>{throw new Error('This verifier cannot send email.');}}),fetch=testFetch(app);
 try{
  await app.modules.ready();
  const owner=await db.prepare("SELECT id,role FROM users WHERE role='OWNER' AND status='ACTIVE' ORDER BY id LIMIT 1").get();assert.ok(owner);
  const token=randomUUID(),csrf=randomUUID();
  await app.modules.transactions.run(owner,tag,()=>db.prepare("INSERT INTO sessions(user_id,token_hash,csrf_token,expires_at) VALUES(?,?,?,now()+interval '1 hour')").run(owner.id,tokenDigest(token),csrf));
  const headers={cookie:'crm_session='+token,'x-csrf-token':csrf,'content-type':'application/json'},root='http://localhost/api/crm/';
  const bytes=priceWorkbookFixture([PO_HEADERS,...Array.from({length:75},(_,i)=>[tag+i,'00010','SAMPLE-'+i,'Rollback-only source','10',i===74?'11':'2','SAMPLE vendor','Immediate'])]);
  const order={filename:'SAMPLE-errors.xlsx',base64:bytes.toString('base64'),requestKey:randomUUID(),reason:tag};
  const price={format:'CSV',filename:'SAMPLE-errors.csv',contentBase64:Buffer.from('Part,UOM,Price,MOQ,Discount\n'+tag+',NOS,1,1,0').toString('base64'),metadata:{name:tag,currency:'INR',effectiveFrom:'2026-01-01',effectiveTo:'2026-12-31',discountPercent:'0'},mapping:{discountUnit:'PERCENT',dataStartRow:2,columns:{partCode:0,uom:1,unitPrice:2,minQuantity:3,discountPercent:4}},reason:tag};
  const check=async(name,fn)=>{await fn();checks++;console.log('PASS',name);};
  for(const [path,body]of [['order-imports/errors',order],['price-imports/errors',price]]){
   await check(path+' requires authentication',async()=>assert.equal((await fetch(root+path,{method:'POST',body:JSON.stringify(body),headers:{'content-type':'application/json'}})).status,401));
   await check(path+' requires CSRF',async()=>assert.equal((await fetch(root+path,{method:'POST',body:JSON.stringify(body),headers:{cookie:headers.cookie,'content-type':'application/json'}})).status,403));
   await check(path+' returns a real downloadable CSV and records only source metadata',async()=>{
    const res=await fetch(root+path,{method:'POST',headers,body:JSON.stringify(body)});assert.equal(res.status,200,await res.clone().text());
    assert.match(res.headers.get('content-type'),/^text\/csv/);assert.match(res.headers.get('content-disposition'),/^attachment;/);assert.equal(res.headers.get('cache-control'),'no-store');
    const text=await res.text();assert.match(text,/Validation issues/);if(path.startsWith('order'))assert.match(text,/"76"/);else assert.match(text,new RegExp(tag));
   });
  }
  await check('Downloads do not create import batches or activate prices',async()=>{
   assert.equal((await db.prepare("SELECT count(*)::integer AS n FROM crm_order_import_batches WHERE filename='SAMPLE-errors.xlsx'").get()).n,0);
   assert.equal((await db.prepare("SELECT count(*)::integer AS n FROM crm_price_import_workflows WHERE metadata->>'name'=?").get(tag)).n,0);
   const events=await db.prepare("SELECT entity,new_value FROM audit_logs WHERE reason=? AND action='ERROR_REPORT_DOWNLOAD'").all(tag);assert.equal(events.length,2);assert.ok(events.every(e=>!JSON.stringify(e.new_value).includes('Rollback-only source')));
  });
  await check('Completed-order evidence read route rejects an unauthenticated browser',async()=>assert.equal((await fetch('http://localhost/api/v1/customers/1/classification/orders?companyId='+randomUUID())).status,401));
 }finally{await app.close();}
});
console.log(JSON.stringify({mode:'RDS_ROLLBACK_HTTP_VERIFICATION',passed:true,checks,retainedFixtures:0,emailsSent:0,tallyWrites:0}));
