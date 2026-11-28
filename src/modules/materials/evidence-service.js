import {s,validate} from '../../core/schema.js';
import {fingerprint} from '../../core/runtime.js';
import {conflict,forbidden,notFound,validationFailed} from '../../core/errors.js';
import {hasPermission} from '../../rbac.js';
import {supportOriginal,SUPPORT_FILE_KINDS} from './evidence-domain.js';

const metadata='id,case_id,event_id,kind,name,mime,size,sha256,status,version,created_by,created_at,archived_by,archived_at,archive_reason';
const text=value=>{if(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value))throw validationFailed('Use plain text without control characters.');return value;};

/** Files remain bound to the existing physical case and its permission boundary. */
export class MaterialEvidence {
 constructor({materials}){this.materials=materials;this.db=materials.db;}
 one(sql,...args){return this.materials.one(sql,...args);}
 all(sql,...args){return this.materials.all(sql,...args);}
 async context(actor,caseId,{write=false,lock=false}={}){
  this.materials.access(actor,write);
  const row=await this.one('SELECT id,operation_id,status,version FROM crm_material_cases WHERE id=?'+(lock?' FOR UPDATE':''),validate(s.uuid(),caseId));
  if(!row)throw notFound('Material case not found.');
  const operation=await this.materials.operation(actor,row.operation_id,lock);
  if(write){this.materials.assigned(actor,operation);if(['CLOSED','CANCELLED'].includes(row.status))throw conflict('Closed material history cannot accept evidence changes.');}
  return {row,operation};
 }
 async list(actor,caseId,query){
  const {row}=await this.context(actor,caseId),page=validate(s.int({min:1,max:100000}),Number(query.get('page')||1));
  return {data:await this.all('SELECT '+metadata+' FROM crm_material_evidence WHERE case_id=? ORDER BY created_at DESC,id LIMIT 25 OFFSET ?',row.id,(page-1)*25),pagination:{page,pageSize:25,total:(await this.one('SELECT count(*)::integer AS n FROM crm_material_evidence WHERE case_id=?',row.id)).n}};
 }
 async upload(actor,caseId,body){
  this.materials.access(actor,true);validate(s.uuid(),caseId);
  const b=validate(s.object({requestKey:s.uuid(),version:s.int({min:1}),eventId:s.uuid().optional(),kind:s.enum(SUPPORT_FILE_KINDS),file:s.object({name:s.string({min:1,max:200}),base64:s.string({min:4,max:2796204,trim:false})}),reason:s.reason()}),body),file=supportOriginal(b.file),reason=text(b.reason);
  const hash=fingerprint({caseId,version:b.version,eventId:b.eventId??null,kind:b.kind,name:file.name,sha256:file.sha256,reason});
  return this.materials.write(actor,reason,async()=>{
   const previous=await this.one('SELECT '+metadata+',request_hash FROM crm_material_evidence WHERE request_key=?',b.requestKey);
   if(previous){if(previous.case_id!==caseId||previous.created_by!==actor.id||previous.request_hash!==hash)throw conflict('This retry key has different evidence.');await this.context(actor,caseId);const {request_hash,...visible}=previous;return visible;}
   const {row}=await this.context(actor,caseId,{write:true,lock:true});
   if(row.version!==b.version)throw conflict('The material case changed. Reload before uploading.');
   if(b.eventId&&!await this.one('SELECT id FROM crm_material_events WHERE id=? AND case_id=?',b.eventId,row.id))throw validationFailed('Choose a movement from this material case.');
   if(await this.one('SELECT id FROM crm_material_evidence WHERE case_id=? AND sha256=?',row.id,file.sha256))throw conflict('This original file is already retained in this case, including its archived history.');
   if((await this.one('SELECT count(*)::integer AS n FROM crm_material_evidence WHERE case_id=?',row.id)).n>=100)throw conflict('This case has reached its 100-file evidence limit. Review its retained files before adding more.');
   const saved=await this.one('INSERT INTO crm_material_evidence(case_id,event_id,request_key,request_hash,kind,name,mime,bytes,size,sha256,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?) RETURNING '+metadata,row.id,b.eventId??null,b.requestKey,hash,b.kind,file.name,file.mime,file.bytes,file.bytes.length,file.sha256,actor.id);
   await this.audit(actor,row.id,saved.id,'EVIDENCE_UPLOAD',reason);
   return saved;
  });
 }
 async archive(actor,caseId,evidenceId,body){
  this.materials.access(actor,true);
  if(!hasPermission(actor,'operations.approve'))throw forbidden('An authorised independent reviewer must archive evidence.');
  const b=validate(s.object({version:s.int({min:1}),caseVersion:s.int({min:1}),reason:s.reason()}),body),reason=text(b.reason);
  return this.materials.write(actor,reason,async()=>{
   const {row}=await this.context(actor,caseId,{write:true,lock:true});
   if(row.version!==b.caseVersion)throw conflict('The material case changed. Reload before archival review.');
   const file=await this.one('SELECT '+metadata+' FROM crm_material_evidence WHERE id=? AND case_id=? FOR UPDATE',validate(s.uuid(),evidenceId),row.id);
   if(!file)throw notFound('Evidence not found in this case.');
   if(file.created_by===actor.id)throw forbidden('The uploader cannot archive their own evidence.');
   if(file.version!==b.version||file.status!=='ACTIVE')throw conflict('Evidence changed. Reload its history.');
   const archived=await this.one("UPDATE crm_material_evidence SET status='ARCHIVED',version=version+1,archived_by=?,archived_at=clock_timestamp(),archive_reason=? WHERE id=? RETURNING "+metadata,actor.id,reason,file.id);
   await this.audit(actor,row.id,file.id,'EVIDENCE_ARCHIVE',reason);return archived;
  });
 }
 async download(actor,caseId,evidenceId,body){
  const reason=text(validate(s.reason(),body?.reason));
  return this.materials.write(actor,reason,async()=>{
   const {row}=await this.context(actor,caseId),file=await this.one('SELECT id,name,mime,bytes,sha256,status FROM crm_material_evidence WHERE id=? AND case_id=?',validate(s.uuid(),evidenceId),row.id);
   if(!file)throw notFound('Evidence not found in this case.');
   await this.audit(actor,row.id,file.id,'EVIDENCE_DOWNLOAD',reason);
   return {...file,bytes:Buffer.from(file.bytes)};
  });
 }
 audit(actor,caseId,evidenceId,action,reason){return this.materials.audit.record({actorId:actor.id,entity:'SUPPORT_MATERIAL',recordId:caseId,action,reason,newValue:{evidenceId}});}
}
