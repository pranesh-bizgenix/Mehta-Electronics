import {test} from 'node:test';import assert from 'node:assert/strict';import {EventEmitter} from 'node:events';
import {createControlDeskServer} from '../src/controldesk-server.js';
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
function setup(){
 const preparation=deferred(),database=deferred(),events=[],server=new EventEmitter();let handler;
 server.listen=(port,host)=>{events.push(['listen',port,host]);server.listening=true;queueMicrotask(()=>server.emit('listening'));};
 server.close=done=>{events.push(['close']);server.listening=false;done();};
 const web={prepare:()=>preparation.promise,close:async()=>events.push(['web-close']),getRequestHandler:()=>async(req,res)=>{events.push(['web-request']);res.end('web-ready');}};
 const starting=createControlDeskServer({api:async(req,res)=>{await database.promise;events.push(['authorized-api-handler']);res.end('api-ready');},host:'127.0.0.1',port:3000,listenBeforeReady:true,serverFactory:fn=>{handler=fn;return server;},webFactory:()=>web});
 const response=()=>({headersSent:false,body:null,writeHead(status){this.status=status;this.headersSent=true;},end(body){this.body=body;}});
 return {preparation,database,events,server,starting,request:(url,res)=>handler({url},res),response};
}
test('the existing listener binds before slow startup while UI/API handlers wait for readiness',async()=>{
 const f=setup();await Promise.resolve();assert.deepEqual(f.events[0],['listen',3000,'127.0.0.1']);
 const api=f.response(),web=f.response(),apiRequest=f.request('/api/auth/me',api),webRequest=f.request('/login',web);
 await Promise.resolve();assert.equal(api.body,null);assert.equal(web.body,null);assert.ok(!f.events.some(e=>e[0]==='authorized-api-handler'));
 f.preparation.resolve();const combined=await f.starting;await webRequest;assert.equal(web.body,'web-ready');assert.equal(api.body,null);
 f.database.resolve();await apiRequest;assert.equal(api.body,'api-ready');await combined.close();assert.equal(f.server.listening,false);
});
test('failed application readiness returns the existing sanitized 503 without invoking an API handler',async()=>{
 const f=setup();f.preparation.resolve();const combined=await f.starting,res=f.response(),request=f.request('/api/auth/me',res);
 f.database.reject(Error('private connection details'));await request;assert.equal(res.status,503);assert.ok(!res.body.includes('private'));assert.ok(!f.events.some(e=>e[0]==='authorized-api-handler'));await combined.close();
});
test('a frontend preparation failure closes the early listener',async()=>{
 const f=setup();f.preparation.reject(Error('test build unavailable'));await assert.rejects(f.starting,/test build/);assert.equal(f.server.listening,false);assert.ok(f.events.some(e=>e[0]==='web-close'));
});
