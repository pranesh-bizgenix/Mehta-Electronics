import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import vm from 'node:vm';
const args=process.argv.slice(2);
if(args.length!==1)throw Error('Pass the original MEHETA blueprint file path.');
const original=JSON.parse(await fs.readFile(args[0],'utf8')),updated=JSON.parse(await fs.readFile('verification-output/meheta-prefill/MEHETA.prefill.blueprint.json','utf8'));
function modules(value,result=new Map()){
 if(!value||typeof value!=='object')return result;
 if(value.module){assert.ok(!result.has(value.id),'Repeated module identity');result.set(value.id,value);}
 for(const [key,child]of Object.entries(value))if(key!=='metadata'){
  if(Array.isArray(child))child.forEach(v=>modules(v,result));else if(child&&typeof child==='object')modules(child,result);
 }
 return result;
}
const before=modules(original),after=modules(updated),expected=[41,42,110,111,112],changed=[];
assert.deepEqual([...before.keys()],[...after.keys()]);
for(const [id,value]of before){
 const next=after.get(id);
 if(JSON.stringify(value.mapper)!==JSON.stringify(next.mapper)){
  assert.ok(expected.includes(id),'Unexpected modified module');changed.push(id);
  assert.equal(value.module,'code:ExecuteCode');
  const oldCode=value.mapper.codeEditorJavascript,newCode=next.mapper.codeEditorJavascript;
  new vm.Script('(function(input){'+newCode+'\n})'); // Compile only; never execute supplied blueprint code.
  value.mapper.codeEditorJavascript=newCode;
  assert.deepEqual(value,next,'Only the code field may change');
  if([41,42].includes(id)){
   const start=newCode.indexOf('const schema=')+'const schema='.length,end=newCode.indexOf(';',start),schema=JSON.parse(newCode.slice(start,end));
   for(const field of ['place_of_supply','valid_until','supply_type']){assert.equal(schema.properties[field].nullable,true);assert.ok(schema.required.includes(field));}
  }else{
   assert.ok(newCode.includes('header.requirementSummary=requirementSummary'));
   for(const identity of ['const mailboxIdentity=','const sourceKey=','eventId:']){
    assert.deepEqual(newCode.split('\n').filter(l=>l.includes(identity)),oldCode.split('\n').filter(l=>l.includes(identity)),'Retain existing delivery identity');
   }
  }
 }
}
assert.deepEqual(changed.sort((a,b)=>a-b),expected);
// Replacing only reviewed code in the parsed original must explain the whole output.
assert.deepEqual(original,updated,'Routes, connections, filters and other flows must remain unchanged');
console.log(JSON.stringify({passed:true,reviewedModuleIds:expected,compiledOnly:true,externalActions:0}));
