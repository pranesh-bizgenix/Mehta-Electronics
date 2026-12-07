import {createHash} from 'node:crypto';
import {validationFailed,conflict} from '../../core/errors.js';
import {fingerprint} from '../../core/runtime.js';

export const MAX_ATTACHMENT_BYTES=12*1024*1024;
// Leave room for MIME/base64 expansion under common 25 MB mail limits.
export const MAX_PACKAGE_BYTES=16*1024*1024;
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
