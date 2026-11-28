import {PerformancePlanning} from './service.js';
export function performanceRoutes({db,route,json,readJson}){
 const s=new PerformancePlanning({db}),query=c=>Object.fromEntries(c.url.searchParams),get=(path,fn)=>route('GET',path,'authenticated',async c=>json(c.res,200,await fn(c))),post=(path,fn)=>route('POST',path,'authenticated',async c=>json(c.res,200,{data:await fn(c,await readJson(c.req))}));
 const file=(path,fn)=>route('POST',path,'authenticated',async c=>{const b=await readJson(c.req),f=await fn(c,b);c.res.writeHead(200,{'content-type':f.mimeType,'content-length':f.bytes.length,'content-disposition':`${b.preview?'inline':'attachment'}; filename="${f.filename}"`,'cache-control':'no-store','x-content-type-options':'nosniff','content-security-policy':"sandbox; default-src 'none'; frame-ancestors 'self'"});c.res.end(f.bytes);});
 return [
  get('/api/crm/performance/options',async c=>({data:await s.options(c.user,c.url.searchParams.get('kind'))})),
  get('/api/crm/performance/records',c=>s.list(c.user,c.url.searchParams.get('kind'),query(c))),
  post('/api/crm/performance/records',(c,b)=>s.create(c.user,b)),
  get('/api/crm/performance/records/:id',async c=>({data:await s.detail(c.user,c.params.id)})),
  post('/api/crm/performance/records/:id/review',(c,b)=>s.review(c.user,c.params.id,b)),
  get('/api/crm/performance/orders/:id',async c=>({data:await s.orderInfo(c.user,c.params.id)})),
  get('/api/crm/performance/sources',async c=>({data:await s.choices(c.user,c.url.searchParams.get('search')||'')})),
  get('/api/crm/performance/sources/:id',async c=>({data:await s.source(c.user,c.params.id,c.url.searchParams.get('basis')||'VERIFIED_CONVERSION')})),
  get('/api/crm/performance/report',async c=>({data:await s.performance(c.user,query(c))})),
  file('/api/crm/performance/report/pdf',(c,b)=>s.performanceExport(c.user,b)),
  file('/api/crm/performance/report/xlsx',(c,b)=>s.performanceExport(c.user,b,true)),
  file('/api/crm/performance/records/:id/pdf',(c,b)=>s.export(c.user,c.params.id,b)),
  file('/api/crm/performance/records/:id/xlsx',(c,b)=>s.export(c.user,c.params.id,b,true))
 ];
}
