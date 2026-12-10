import {createHash} from 'node:crypto';
import {validationFailed,conflict} from '../../core/errors.js';
import {fingerprint} from '../../core/runtime.js';
import {s} from '../../core/schema.js';

export const MAX_ATTACHMENT_BYTES=12*1024*1024;
// Leave room for MIME/base64 expansion under common 25 MB mail limits.
export const MAX_PACKAGE_BYTES=16*1024*1024;
// A base64 upload stays below the hosted request limit. Generated PDFs retain
// the existing larger limit and cannot be replaced by an uploaded document.
export const MAX_MANUAL_ATTACHMENT_BYTES=2*1024*1024;
export const manualAttachmentRequest=s.object({filename:s.string({min:5,max:184}),base64:s.string({min:1,max:2796204}),reason:s.reason(),expectedFingerprint:s.string({pattern:/^[a-f0-9]{64}$/})});
export function manualPdfAttachment({filename,base64}){
 if(typeof base64!=='string'||base64.length>4*Math.ceil(MAX_MANUAL_ATTACHMENT_BYTES/3)||!base64.length||base64.length%4||!/^[A-Za-z0-9+/]*={0,2}$/.test(base64))throw validationFailed('Choose a PDF of at most 2 MiB.');
 const bytes=Buffer.from(base64,'base64');
 if(bytes.toString('base64')!==base64||bytes.length>MAX_MANUAL_ATTACHMENT_BYTES||!bytes.subarray(-1024).includes(Buffer.from('%%EOF')))throw validationFailed('The PDF is incomplete or exceeds 2 MiB.');
 return pdfAttachment({filename,bytes});
}
export function pdfAttachment(file){
 const content=Buffer.from(file.bytes??file.content??[]),filename=String(file.filename??'');
 if(!/^[^\\/\x00-\x1f\x7f]{1,180}\.pdf$/i.test(filename)||content.length<5||content.length>MAX_ATTACHMENT_BYTES||content.subarray(0,5).toString()!=='%PDF-')throw validationFailed('Use a valid, bounded PDF generated or verified by the CRM.');
 return {filename,content,contentType:'application/pdf',size:content.length,sha256:createHash('sha256').update(content).digest('hex'),financeOnly:Boolean(file.financeOnly??file.finance_only)};
}
export function pdfPackage(files){
 if(!Array.isArray(files)||files.length>8)throw validationFailed('An email may contain at most eight verified PDFs.');
 const attachments=files.map(pdfAttachment);
 if(attachments.reduce((n,f)=>n+f.size,0)>MAX_PACKAGE_BYTES)throw validationFailed('Email PDFs exceed the 16 MiB package limit.');
 if(new Set(attachments.map(f=>f.filename.toLowerCase())).size!==attachments.length)throw validationFailed('Attachment filenames must be unique.');
 return attachments;
}
export const attachmentManifest=files=>files.map(({filename,size,sha256,financeOnly})=>({filename,size,sha256,financeOnly:Boolean(financeOnly)}));
export const packageFingerprint=(source,files)=>fingerprint({source,attachments:attachmentManifest(files)});
export function verifyStoredPackage(rows){
 const files=pdfPackage(rows);
 for(let i=0;i<files.length;i++)if(files[i].sha256!==rows[i].sha256)throw conflict('An email attachment failed its integrity check. Prepare and review the document again.','ATTACHMENT_CHANGED');
 return files;
}
