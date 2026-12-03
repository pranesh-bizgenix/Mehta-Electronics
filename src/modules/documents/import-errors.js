import {validationFailed} from '../../core/errors.js';

// Excel treats CSV cells as formulas even when quoted. Prefix risky text and
// quote every cell; preserve Unicode, commas and source-row identifiers.
export function csvCell(value){
 let text=String(value??'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'');
 if(/^[\s\uFEFF]*[=+\-@]/u.test(text))text="'"+text;
 return '"'+text.replaceAll('"','""')+'"';
}
const readableIssue=value=>/^[A-Z][A-Z0-9_]*$/.test(value)?value.toLowerCase().replaceAll('_',' ').replace(/\b(po|uom|sku|crm|gst|hsn)\b/g,word=>word.toUpperCase()).replace(/^./,first=>first.toUpperCase()):value;
export function importErrorReport(rows,{skipped=[]}={}){
 if(!Array.isArray(rows)||!Array.isArray(skipped)||rows.length>25000||skipped.length>25000)throw validationFailed('The error report exceeds its supported row limit.');
 const errors=rows.filter(row=>Array.isArray(row.issues)&&row.issues.length);
 const lines=[['Worksheet / source','Source row','Reference','Product code','Validation issues','Issue codes'],...errors.map(row=>[row.sheet??'',row.sourceRow??'',row.reference??'',row.productCode??'',row.issues.map(readableIssue).join('; '),row.issues.join('; ')]),...skipped.map(name=>[name,'','','','Source element was excluded by the detected import layout; review the original workbook.','SOURCE_ELEMENT_EXCLUDED'])];
 const bytes=Buffer.from('\uFEFF'+lines.map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n','utf8');
 if(bytes.length>8*1024*1024)throw validationFailed('The error report exceeds 8 MiB. Review the source in smaller batches.');
 return {bytes,errorRows:errors.length,skippedSourceEntries:skipped.length,mimeType:'text/csv; charset=utf-8'};
}
