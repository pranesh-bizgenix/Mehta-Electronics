import {test} from 'node:test';import assert from 'node:assert/strict';
import {tallyFlatFields} from '../src/tally-flat-fields.js';
import {visibilityBatches} from '../src/tally-visibility-replay.js';

test('bounded field preparation preserves JSON Pointer paths, nulls, empty containers and exact source strings',()=>{
 const source=JSON.parse('{"a/b":{"~key":[{"#text":"9007199254740993.12","@_TYPE":"Amount"},null,[],{}]},"empty":"","yes":true,"number":42,"__proto__":{"constructor":"original"}}');
 const fields={...tallyFlatFields(source,'/xml')};
 assert.deepEqual(fields,{'/xml/a~1b/~0key/0/#text':'9007199254740993.12','/xml/a~1b/~0key/0/@_TYPE':'Amount','/xml/a~1b/~0key/1':null,'/xml/a~1b/~0key/2':[],'/xml/a~1b/~0key/3':{},'/xml/empty':'','/xml/yes':true,'/xml/number':42,'/xml/__proto__/constructor':'original'});
 assert.deepEqual({...tallyFlatFields([],'/xml')},{'/xml':[]});assert.deepEqual({...tallyFlatFields(null,'/xml')},{'/xml':null});
 assert.equal(Object.getPrototypeOf(tallyFlatFields(source)),null);
 assert.deepEqual({...tallyFlatFields({date:new Date('2026-12-08T00:00:00Z'),empty:{missing:undefined},array:[undefined]},'/stored')},{'/stored/date':'2026-12-08T00:00:00.000Z','/stored/empty':{},'/stored/array/0':null});
});
test('visibility fields exclude redundant source/fetch metadata and include scoped stored fields without mutating raw data',()=>{
 const raw={GUID:{'#text':'source'},AMOUNT:{'#text':'9007199254740993.12'}},row={entity:'vouchers',key:'id',name:'original',raw,stored:{name:'original',raw_record:raw,fetched_at:'excluded',missing:undefined}};
 const [batch]=visibilityBatches([row],{company_id:'company',session_id:'session'});
 assert.equal(batch[0].raw,raw);assert.equal(batch[0].fields['/stored/company_id'],'company');assert.equal(batch[0].fields['/stored/session_id'],'session');
 assert.equal(batch[0].fields['/xml/AMOUNT/#text'],'9007199254740993.12');assert.ok(!Object.keys(batch[0].fields).some(key=>/raw_record|fetched_at|missing/.test(key)));
});
