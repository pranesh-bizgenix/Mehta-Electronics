import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chooseImportedCompany} from '../lib/company-selection.ts';

test('an archived restored selection moves to the active source; an explicit history selection stays',()=>{
  const companies=[{id:'archived',has_active_import:false},{id:'fresh',has_active_import:true}];
  assert.equal(chooseImportedCompany(companies,'archived'),'fresh');
  assert.equal(chooseImportedCompany(companies,'archived',true),'archived');
  assert.equal(chooseImportedCompany(companies,'fresh'),'fresh');
  assert.equal(chooseImportedCompany(companies,null),'fresh');
});
test('legacy responses, empty lists and removed companies keep their existing fallback behavior',()=>{
  assert.equal(chooseImportedCompany([{id:'old'},{id:'other'}],'other'),'other');
  assert.equal(chooseImportedCompany([{id:'archived',has_active_import:false}],'archived'),'archived');
  assert.equal(chooseImportedCompany([{id:'fresh',has_active_import:true}],'removed'),'fresh');
  assert.equal(chooseImportedCompany([],null),null);
});
