import {test} from 'node:test';
import assert from 'node:assert/strict';
import {logisticsGodown} from '../src/tally-logistics.js';

test('godown details preserve delivered identity and address without exposing financial fields',()=>{
 const raw={GUID:{'#text':'source-id'},MASTERID:{'#text':'42'},PARENT:{'#text':'Primary'},
  'ADDRESS.LIST':{ADDRESS:[{'#text':'Warehouse building'},{'#text':'Industrial estate'}]},STATENAME:{'#text':'Tamil Nadu'},COUNTRYNAME:{'#text':'India'},PINCODE:{'#text':'600001'},
  CLOSINGVALUE:{'#text':'9007199254740993.12'},RATE:{'#text':'999'},'BANKALLOCATIONS.LIST':{AMOUNT:'100'}};
 const result=logisticsGodown({record_key:'location-key',name:'Main store',raw_record:raw,observed_at:'2026-12-08T09:00:00Z'});
 assert.deepEqual(result.address,['Warehouse building','Industrial estate']);assert.equal(result.guid,'source-id');assert.equal(result.masterId,'42');assert.equal(result.parent,'Primary');
 assert.equal(result.pincode,'600001');assert.equal(result.detailsAvailable,true);
 assert.doesNotMatch(JSON.stringify(result),/9007199254740993|999|BANKALLOCATIONS|CLOSINGVALUE|raw_record/);
 assert.equal(logisticsGodown({record_key:'list-key',name:'No detail yet'}).detailsAvailable,undefined);
});
