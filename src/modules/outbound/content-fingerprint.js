import {fingerprint} from '../../core/runtime.js';

/** Keep legacy manual-text fingerprints stable; source replies also bind the
 * reviewed request revision and exact linked commercial document/version. */
export function outboundFingerprint(content,{sourceVersion=null,enquiryId=null,quotationId=null,salesOrderId=null,linkedRecordVersion=null,documentBinding=null}={}){
 const value=sourceVersion===null&&linkedRecordVersion===null?content:{...content,binding:{sourceVersion,enquiryId,quotationId,salesOrderId,linkedRecordVersion}};
 return fingerprint(documentBinding?{...value,documentBinding}:value);
}
