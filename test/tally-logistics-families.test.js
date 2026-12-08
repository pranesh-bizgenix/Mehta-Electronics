import {test} from 'node:test';import assert from 'node:assert/strict';
import {logisticsSourceFamilies} from '../src/tally-logistics.js';
test('read-only logistics families follow native parent evidence without guessing names or allowing cycles',()=>{
 const families=logisticsSourceFamilies([{name:'Stock Transfer',parent_name:'Stock Journal'},{name:'Site transfer',parent_name:'Stock Transfer'},{name:'Sales Delivery',parent_name:'Sales'},
  {name:'cycle-a',parent_name:'cycle-b'},{name:'cycle-b',parent_name:'cycle-a'},{name:'ambiguous',parent_name:'Stock Journal'},{name:'ambiguous',parent_name:'Sales'}]);
 assert.equal(families.get('Stock Transfer'),'Stock Journal');assert.equal(families.get('Site transfer'),'Stock Journal');assert.equal(families.get('Material In'),'Material In');
 assert.equal(families.has('Sales Delivery'),false);assert.equal(families.has('cycle-a'),false);assert.equal(families.has('ambiguous'),false);
 assert.equal(logisticsSourceFamilies([]).has('Stock Transfer'),false);
});
