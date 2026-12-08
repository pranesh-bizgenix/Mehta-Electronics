import {test} from 'node:test';
import assert from 'node:assert/strict';
import {TallyVisibilityRepository} from '../src/tally-visibility-repository.js';

test('ledger parent lookup uses the company-scoped current cache instead of scanning raw history',async()=>{
  let query,args;
  const repo=new TallyVisibilityRepository({prepare(text){query=text;return {all:async(...values)=>{args=values;return [{parent_name:'Sundry Debtors'}];}};}});
  assert.deepEqual(await repo.parents('selected-company'),[{parent_name:'Sundry Debtors'}]);
  assert.match(query,/FROM tally_visibility_current_cache WHERE company_id=\? AND entity='ledgers'/);
  assert.deepEqual(args,['selected-company']);
});

test('column cache revisions follow the existing field catalogue and retain financial isolation',async()=>{
  let version=1,reads=0;
  const calls=[];
  const repo=new TallyVisibilityRepository({prepare(text){return {
    get:async(...args)=>{calls.push({text,args});return {n:version,last_key:'last'};},
    all:async(...args)=>{calls.push({text,args});reads++;return [{key:'/xml/NAME'},...(version>1?[{key:'/xml/NEW'}]:[])];}
  };}});
  const scope={companyId:'selected-company',entity:'items',financial:false,cte:'public-scope',args:['selected-company','items']};
  assert.ok((await repo.catalogue(scope)).includes('/xml/NAME'));
  await repo.catalogue(scope);assert.equal(reads,1);
  version++;assert.ok((await repo.catalogue(scope)).includes('/xml/NEW'));assert.equal(reads,2);
  await repo.catalogue({...scope,financial:true,cte:'financial-scope'});assert.equal(reads,3);
  for(const call of calls){assert.match(call.text,/FROM tally_visibility_field_catalogue/);assert.deepEqual(call.args,['selected-company','items']);}
  assert.ok(calls.slice(0,-2).every(call=>call.text.includes('AND nonfinancial')));
  assert.ok(calls.slice(-2).every(call=>!call.text.includes('AND nonfinancial')));
});
