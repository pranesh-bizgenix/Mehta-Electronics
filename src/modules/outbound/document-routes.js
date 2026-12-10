import {DOCUMENT_MAIL_TYPES} from './document-sources.js';
import {s,validate} from '../../core/schema.js';
import {hasPermission} from '../../rbac.js';
import {manualAttachmentRequest} from './document-package.js';

export function documentMailRoutes({outbound,route,json,readJson}){
 const service=outbound.documents;
 return [
  route('GET','/api/v1/messages/document-types','outbound.read',async({res,user})=>{const data=[];for(const [value,d]of Object.entries(DOCUMENT_MAIL_TYPES)){if(!hasPermission(user,d.permission))continue;try{await service.require(user,d.department);data.push({value,label:d.label,department:d.department});}catch(error){if(error.status!==403)throw error;}}json(res,200,{data});}),
  route('GET','/api/v1/messages/document-candidates','outbound.read',async({res,user,url})=>{const purpose=validate(s.enum(Object.keys(DOCUMENT_MAIL_TYPES)),url.searchParams.get('purpose'));await service.require(user,DOCUMENT_MAIL_TYPES[purpose].department);json(res,200,{data:await service.sources.candidates(user,purpose,url.searchParams.get('search')||'')});}),
  route('POST','/api/v1/messages/document-preview','outbound.read',async({req,res,user})=>json(res,200,{data:await service.preview(user,await readJson(req))})),
  route('POST','/api/v1/messages/document-drafts','outbound.read',async({req,res,user})=>json(res,200,{data:await service.prepare(user,await readJson(req))})),
  route('POST','/api/v1/messages/drafts/:id/documents','outbound.read',async({req,res,user,params})=>{validate(s.uuid(),params.id);json(res,200,{data:await service.attach(user,params.id,await readJson(req))});}),
  route('POST','/api/v1/messages/drafts/:id/attachments','outbound.read',async({req,res,user,params})=>{validate(s.uuid(),params.id);const b=validate(manualAttachmentRequest,await readJson(req,3*1024*1024));json(res,200,{data:await service.upload(user,params.id,b)});}),
  route('POST','/api/v1/messages/drafts/:id/attachments/:attachmentId/pdf','outbound.read',async({req,res,user,params})=>{
   const b=validate(s.object({reason:s.reason(),preview:s.bool().optional()}),await readJson(req)),file=await service.file(user,params.id,params.attachmentId);
   res.writeHead(200,{'content-type':'application/pdf','content-length':file.bytes.length,'content-disposition':`${b.preview?'inline':'attachment'}; filename="${file.filename.replace(/[^A-Za-z0-9_.-]/g,'-')}"`,'cache-control':'no-store','x-content-type-options':'nosniff','content-security-policy':"sandbox; default-src 'none'; frame-ancestors 'self'"});res.end(file.bytes);
  })
 ];
}
