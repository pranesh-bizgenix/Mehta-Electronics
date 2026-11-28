import {validationFailed} from '../../core/errors.js';
import {validateOriginal} from '../../sales-orders.js';

export const SUPPORT_FILE_LIMIT=2*1024*1024;
export const SUPPORT_FILE_KINDS=['RECEIPT_PHOTO','INSPECTION_REPORT','SUPPLIER_ACK','DELIVERY_PROOF','OTHER'];
export function supportOriginal(input){
 if(typeof input?.base64!=='string'||input.base64.length>Math.ceil(SUPPORT_FILE_LIMIT/3)*4)throw validationFailed('Choose a PDF, PNG or JPEG no larger than 2 MB.');
 const file=validateOriginal(input);
 if(file.bytes.length>SUPPORT_FILE_LIMIT||/[\x7f]/.test(file.name))throw validationFailed('Use a valid filename and a file no larger than 2 MB.');
 if(file.mime==='application/pdf'&&!file.bytes.subarray(-2048).includes(Buffer.from('%%EOF')))throw validationFailed('Choose a complete PDF.');
 if(file.mime==='image/png'&&(file.bytes.length<45||file.bytes.subarray(12,16).toString()!=='IHDR'||!file.bytes.subarray(-12,-8).equals(Buffer.alloc(4))||file.bytes.subarray(-8,-4).toString()!=='IEND'))throw validationFailed('Choose a complete PNG.');
 return file;
}
