import {MaterialService} from './service.js';
import {MaterialEvidence} from './evidence-service.js';
import {validationFailed} from '../../core/errors.js';
export function materialRoutes({db,route,json,readJson,operations}){
 const service=new MaterialService({db,operations}),evidence=new MaterialEvidence({materials:service});
 const upload=async req=>{let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>3*1024*1024)throw Object.assign(new Error('Evidence upload exceeds 2 MB.'),{status:413});chunks.push(chunk);}try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw validationFailed('Upload valid evidence JSON.');}};
 return [
  route('GET','/api/crm/support/materials','operations.read',async({res,user,url})=>json(res,200,await service.list(user,url.searchParams))),
  route('GET','/api/crm/support/materials/eligible','operations.read',async({res,user,url})=>json(res,200,{data:await service.eligible(user,url.searchParams.get('search')||'')})),
  route('GET','/api/crm/support/materials/sources/:operation','operations.read',async({res,user,params})=>json(res,200,{data:await service.sources(user,params.operation)})),
  route('POST','/api/crm/support/materials','operations.write',async({req,res,user})=>json(res,201,{data:await service.open(user,await readJson(req))})),
  route('GET','/api/crm/support/materials/:id/resources','operations.read',async({res,user,params,url})=>json(res,200,{data:await service.resources(user,params.id,url.searchParams)})),
  route('GET','/api/crm/support/materials/:id','operations.read',async({res,user,params})=>json(res,200,{data:await service.detail(user,params.id)})),
  route('GET','/api/crm/support/materials/:id/evidence','operations.read',async({res,user,params,url})=>json(res,200,await evidence.list(user,params.id,url.searchParams))),
  route('POST','/api/crm/support/materials/:id/evidence','operations.write',async({req,res,user,params})=>json(res,201,{data:await evidence.upload(user,params.id,await upload(req))})),
  route('POST','/api/crm/support/materials/:id/evidence/:file/archive','operations.approve',async({req,res,user,params})=>json(res,200,{data:await evidence.archive(user,params.id,params.file,await readJson(req))})),
  route('POST','/api/crm/support/materials/:id/evidence/:file/download','operations.read',async({req,res,user,params})=>{const f=await evidence.download(user,params.id,params.file,await readJson(req)),name=encodeURIComponent(f.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());res.writeHead(200,{'content-type':f.mime,'content-length':f.bytes.length,'content-disposition':`attachment; filename="support-evidence"; filename*=UTF-8''${name}`,'cache-control':'no-store','x-content-type-options':'nosniff','content-security-policy':"sandbox; default-src 'none'; frame-ancestors 'none'"});res.end(f.bytes);}),
  route('POST','/api/crm/support/materials/:id/actions','operations.write',async({req,res,user,params})=>json(res,200,{data:await service.act(user,params.id,await readJson(req))})),
  route('POST','/api/crm/support/materials/:id/pdf','operations.read',async({req,res,user,params})=>{const b=await readJson(req),f=await service.pdf(user,params.id,b);res.writeHead(200,{'content-type':'application/pdf','content-length':f.bytes.length,'content-disposition':`${b.preview?'inline':'attachment'}; filename="${f.filename}"`,'cache-control':'no-store','x-content-type-options':'nosniff'});res.end(f.bytes);})
 ];
}
