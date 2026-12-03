import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {csvCell,importErrorReport} from '../src/modules/documents/import-errors.js';
import {PriceImportService} from '../src/modules/pricing/service.js';
import {OrderWorkbookService} from '../src/modules/order-imports/service.js';
import {PO_HEADERS} from '../src/modules/order-imports/domain.js';
import {priceWorkbookFixture} from '../test-support/xlsx-fixture.js';

test('CSV preserves Unicode, original row numbers, commas, quotes and multiline issues',()=>{
 const r=importErrorReport([{sheet:'Customer, sheet',sourceRow:12001,productCode:'A"B',issues:['Missing unit','Review\nsecond line']},{sheet:'Ready',sourceRow:1,issues:[]}]);
 const text=r.bytes.toString('utf8');assert.equal(text.charCodeAt(0),0xfeff);assert.equal(r.errorRows,1);assert.match(text,/"12001"/);assert.match(text,/"A""B"/);assert.match(text,/Missing unit; Review\nsecond line/);assert.doesNotMatch(text,/Ready/);
});
for(const value of ['=HYPERLINK("bad")','+SUM(A1)','-1+1','@SUM(A1)',' \t=1','\r\n@bad','\uFEFF=1'])test('Spreadsheet formula is neutralised: '+JSON.stringify(value),()=>assert.ok(csvCell(value).startsWith('"\'')));
test('Normal text and exact decimal strings are not reformatted',()=>{assert.equal(csvCell('00010'),'"00010"');assert.equal(csvCell('0.123456'),'"0.123456"');assert.equal(csvCell('தமிழ்'),'"தமிழ்"');assert.equal(csvCell('A\u0000B'),'"AB"');});
test('Large reports retain every error instead of exporting just the visible page',()=>{
 const rows=Array.from({length:15000},(_,n)=>({sourceRow:n+2,productCode:'SAMPLE-'+n,issues:['MISSING_UOM']}));
 const r=importErrorReport(rows);assert.equal(r.errorRows,15000);assert.match(r.bytes.toString('utf8'),/"15001"/);
 assert.throws(()=>importErrorReport(Array(25001).fill({issues:[]})),{status:422});
});
test('Skipped source elements remain visible and a clean file returns a header-only report',()=>{
 assert.equal(importErrorReport([]).errorRows,0);const r=importErrorReport([],{skipped:['Read me','Sheet row 20 (printed total)']});assert.equal(r.skippedSourceEntries,2);assert.match(r.bytes.toString('utf8'),/printed total/);
});
test('Actual order-workbook parser exports issues beyond its 50-row preview and audits metadata only',async()=>{
 const values=[PO_HEADERS,...Array.from({length:75},(_,i)=>['SAMPLE-PO-'+i,String(i),'SAMPLE-'+i,'Fictional component','10',i===74?'11':'2','SAMPLE VENDOR','Immediate'])];
 const bytes=priceWorkbookFixture(values),input={filename:'SAMPLE-errors.xlsx',base64:bytes.toString('base64'),requestKey:randomUUID(),reason:'Verify all source validation errors'};
 const service=new OrderWorkbookService({db:{}}),events=[];service.tx={run:async(actor,reason,fn)=>fn()};service.audit={record:async e=>events.push(e)};
 const actor={id:1,role:'OWNER'},preview=await service.preview(actor,input);assert.equal(preview.rows.length,50);
 const report=await service.errorReport(actor,input),text=report.bytes.toString('utf8');assert.match(text,/"76"/);assert.match(text,/OPEN_QUANTITY_EXCEEDS_PO_QUANTITY/);
 assert.match(text,/Open quantity exceeds PO quantity/);assert.match(text,/Issue codes/);
 assert.equal(events[0].action,'ERROR_REPORT_DOWNLOAD');assert.ok(!JSON.stringify(events).includes('Fictional component'));
 await assert.rejects(()=>service.errorReport({id:2,role:'STORE_STAFF'},input),{status:403});
});
test('Actual price CSV planning exports its invalid row and refuses unauthorised price access',async()=>{
 const events=[],service=new PriceImportService({repository:{items:async()=>[{id:1,part_code:'SAMPLE-OK',uom:'NOS',status:'ACTIVE',updated_at:'same'}]},transactions:{run:async(actor,reason,fn)=>fn()},audit:{record:async e=>events.push(e)},access:{require(actor){if(actor.role!=='OWNER')throw Object.assign(new Error('Denied'),{status:403});}}});
 const input={format:'CSV',filename:'SAMPLE-prices.csv',contentBase64:Buffer.from('Part,UOM,Price,MOQ,Discount\nSAMPLE-OK,NOS,1.123456,1,0\nSAMPLE-UNKNOWN,NOS,1,1,0').toString('base64'),metadata:{name:'SAMPLE source',currency:'INR',effectiveFrom:'2026-01-01',effectiveTo:'2026-12-31',discountPercent:'0'},mapping:{discountUnit:'PERCENT',dataStartRow:2,columns:{partCode:0,uom:1,unitPrice:2,minQuantity:3,discountPercent:4}},reason:'Verify exact source errors'};
 const report=await service.errorReport({id:1,role:'OWNER'},input);assert.equal(report.errorRows,1);assert.match(report.bytes.toString('utf8'),/SAMPLE-UNKNOWN/);assert.doesNotMatch(report.bytes.toString('utf8'),/SAMPLE-OK/);assert.equal(events.length,1);
 await assert.rejects(()=>service.errorReport({id:2,role:'STORE_STAFF'},input),{status:403});
});
