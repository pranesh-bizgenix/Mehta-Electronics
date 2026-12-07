import test from 'node:test';
import assert from 'node:assert/strict';
import {ReplyStandardizer} from '../src/modules/outbound/reply-standardizer.js';

const config={replyLlmApiKey:'ZZTEST_PRIVATE_KEY',replyLlmModel:'test-enabled-model'};
const response=body=>new Response(JSON.stringify({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify({body})}]}]}));
test('OpenAI Responses uses private auth, strict JSON and no stored response; details and signature survive',async()=>{
 const formatter=new ReplyStandardizer(config,{fetchImpl:async(url,options)=>{
  assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(options.headers.Authorization,'Bearer '+config.replyLlmApiKey);
  const request=JSON.parse(options.body);assert.equal(request.store,false);assert.equal(request.model,config.replyLlmModel);assert.equal(request.text.format.strict,true);
  assert.equal(request.instructions.includes(config.replyLlmApiKey),false);
  return response(JSON.parse(request.input[0].content).employeeReply);
 }});
 const text='Samiksha ko 2 Nos TEST-001 ka rate ₹125.50 batana, delivery confirm nahi hai.';
 const result=await formatter.rewrite(text,'SALES');assert.equal(result.status,'STANDARDIZED');assert.ok(result.body.includes(text));assert.match(result.body,/Dear Customer,/);assert.match(result.body,/Mehta Electric Corporation/);assert.equal(result.manualReviewRequired,true);
});
test('Unconfigured OpenAI preserves the exact raw text without calling a provider',async()=>{
 const text='  raw reply\nsecond line  ';const result=await new ReplyStandardizer({}, {fetchImpl:()=>{throw Error('Must not call');}}).rewrite(text,'ACCOUNTS');assert.equal(result.body,text);assert.equal(result.status,'RAW_FALLBACK');
});
for(const status of [401,429,500])test(`OpenAI HTTP ${status} retains raw reply and does not expose provider errors or key`,async()=>{
 const result=await new ReplyStandardizer(config,{fetchImpl:async()=>new Response(config.replyLlmApiKey,{status})}).rewrite('raw reply','SALES');assert.equal(result.status,'RAW_FALLBACK');assert.equal(JSON.stringify(result).includes(config.replyLlmApiKey),false);
});
test('Timeout saves raw text even when a transport ignores the abort signal',async()=>{
 const result=await new ReplyStandardizer(config,{timeoutMs:10,fetchImpl:()=>new Promise(()=>{})}).rewrite('raw reply','SALES');assert.equal(result.body,'raw reply');assert.equal(result.status,'RAW_FALLBACK');
});
test('Changed identifiers, added numbers, refusal and truncated output all retain raw text',async()=>{
 const invalid=[response('changed identifier'),response('new 999 price'),new Response(JSON.stringify({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'refusal',refusal:'Cannot rewrite'}]}]})),new Response(JSON.stringify({status:'incomplete',output:[]}))];
 for(const value of invalid){const result=await new ReplyStandardizer(config,{fetchImpl:async()=>value}).rewrite('TEST-001 quantity 2','SALES');assert.equal(result.status,'RAW_FALLBACK');assert.equal(result.body,'TEST-001 quantity 2');}
});
test('Oversized responses and placeholder injection retain raw text',async()=>{
 const oversized=await new ReplyStandardizer(config,{fetchImpl:async()=>new Response('x'.repeat(100001))}).rewrite('raw reply','SALES');assert.equal(oversized.status,'RAW_FALLBACK');
 let called=false;const injected=await new ReplyStandardizer(config,{fetchImpl:async()=>{called=true;}}).rewrite('[[KEEP_0]]','SALES');assert.equal(injected.body,'[[KEEP_0]]');assert.equal(called,false);
});
test('Negation loss, added promises and duplicated sentence openings retain the original reply',async()=>{
 for(const [raw,rewritten]of [['no delivery date is confirmed','delivery date is confirmed'],['please review the request','we will deliver tomorrow'],['Please find the document attached.','Please Please find the document attached.']]){
  const result=await new ReplyStandardizer(config,{fetchImpl:async()=>response(rewritten)}).rewrite(raw,'SALES');assert.equal(result.status,'RAW_FALLBACK');assert.equal(result.body,raw);
 }
});
test('Ordinary sentence openings and negations are not hidden as customer names',async()=>{
 const result=await new ReplyStandardizer(config,{fetchImpl:async(url,options)=>{const text=JSON.parse(JSON.parse(options.body).input[0].content).employeeReply;assert.equal(text,'Please review. No delivery date is confirmed.');return response(text);}}).rewrite('Please review. No delivery date is confirmed.','SALES');assert.equal(result.status,'STANDARDIZED');assert.match(result.body,/No delivery date is confirmed\./);
});
