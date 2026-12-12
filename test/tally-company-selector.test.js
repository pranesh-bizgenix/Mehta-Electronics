import {test} from 'node:test';
import assert from 'node:assert/strict';
import {storedTallyRoutes} from '../src/tally-read-routes.js';

test('both company selector aliases preserve native identities, activity flags and display-only name repair',async()=>{
  const rows=[{id:'active',name:'Mehta (from 1-Apr-23) (from 1-Apr-23)',has_active_import:true},{id:'empty',name:'Mehta (1-4-26)',has_active_import:false}];
  let reads=0,response;
  const routes=storedTallyRoutes({db:{prepare:sql=>({all:async()=>{reads++;assert.match(sql,/LEFT JOIN LATERAL/);assert.match(sql,/WHERE v.company_id=c.id ORDER BY v.entity,v.record_key LIMIT 1/);assert.doesNotMatch(sql,/DISTINCT|MATERIALIZED/);return rows;}})},config:{tallyFinancialRoles:[]},route:(method,pattern,permission,handler)=>({method,pattern,permission,handler}),json:(_res,status,body)=>{assert.equal(status,200);response=body;}});
  for(const prefix of ['/tally','/api/tally']){
    const route=routes.find(r=>r.pattern===prefix+'/read-companies');assert.equal(route.permission,'authenticated');
    await route.handler({user:{role:'OWNER'}});
    assert.deepEqual(response.data.map(({display_name,...row})=>row),rows);
    assert.equal(response.data[0].display_name,'Mehta (from 1-Apr-23)');
    assert.equal(response.data[1].display_name,'Mehta (1-4-26)');
  }
  assert.equal(reads,2);
});

test('company selector denies a role without source-read access before querying the database',async()=>{
  const routes=storedTallyRoutes({db:{prepare:()=>{throw Error('Must not read');}},config:{},route:(method,pattern,permission,handler)=>({pattern,handler}),json:()=>{throw Error('Must not respond with records');}});
  await assert.rejects(routes.find(r=>r.pattern==='/api/tally/read-companies').handler({user:{role:'UNKNOWN'}}),{status:403});
});
