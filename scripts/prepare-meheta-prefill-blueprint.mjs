import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import vm from 'node:vm';

// Prepare an importable copy only. No Make API, activation, credential or send action.
const args=process.argv.slice(2);
if(args.length!==1)throw Error('Pass the existing MEHETA blueprint file path.');
const input=path.resolve(args[0]),original=await fs.readFile(input),blueprint=JSON.parse(original.toString('utf8'));
if(blueprint.name!=='MEHETA')throw Error('Expected the existing MEHETA scenario.');
const changed=[];
const extractionChanged=[];
const insertion=`
  const requirementSummary=text(data.requirement_summary,'Requirement summary');
  if(requirementSummary)header.requirementSummary=requirementSummary;
  const extractedState=validText(data.place_of_supply,'Place of supply',/^(0[1-9]|[12][0-9]|3[0-8])$/);
  if(extractedState)header.placeOfSupply=extractedState;
  const extractedValidity=date(data.valid_until,'Quotation validity');
  if(extractedValidity)header.validUntil=extractedValidity;
  const extractedTreatment=validText(data.supply_type,'Supply treatment',/^(DOMESTIC_STANDARD|SEZ|EXPORT|SPECIAL)$/);
  if(extractedTreatment)header.supplyType=extractedTreatment;
`;
function walk(value){
 if(!value||typeof value!=='object')return;
 const code=value.module==='code:ExecuteCode'?value.mapper?.codeEditorJavascript:null;
 if(typeof code==='string'&&code.includes('function mapMakeSalesDelivery(input)')){
  const marker='  if(Number.isSafeInteger(payload.customer_id)&&payload.customer_id>0)header.customerId=payload.customer_id;';
  if(code.split(marker).length!==2||code.includes('header.requirementSummary'))throw Error('Unexpected adapter revision; review before preparing changes.');
  value.mapper.codeEditorJavascript=code.replace(marker,marker+insertion);changed.push(value.id);
 }
 if([41,42].includes(value.id)&&value.module==='code:ExecuteCode'){
  let current=value.mapper.codeEditorJavascript;
  const start=current.indexOf('const schema=')+'const schema='.length,end=current.indexOf(';',start);
  if(start<'const schema='.length||end<start)throw Error('Expected the existing Sales extraction schema.');
  const schema=JSON.parse(current.slice(start,end));
  for(const field of ['place_of_supply','valid_until','supply_type']){
   if(Object.hasOwn(schema.properties,field))throw Error('Extraction field already exists; inspect the new revision.');
   schema.properties[field]={type:'STRING',nullable:true};schema.required.push(field);
  }
  current=current.slice(0,start)+JSON.stringify(schema)+current.slice(end);
  const instructionMarker='const instruction=';
  if(current.split(instructionMarker).length!==2)throw Error('Expected one existing Sales extraction instruction.');
  // The original prompt ends on one physical line; append data-field guidance only.
  const promptStart=current.indexOf(instructionMarker)+instructionMarker.length,promptEnd=current.indexOf(';\n',promptStart);
  const instruction=JSON.parse(current.slice(promptStart,promptEnd));
  const guidance=' Also extract place_of_supply as an explicit two-digit Indian state code only when printed, valid_until as an unambiguous printed quotation expiry date, and supply_type only if explicitly stated as DOMESTIC_STANDARD, SEZ, EXPORT or SPECIAL. Use null when missing or ambiguous. These are customer-source proposals, not approval, jurisdiction or seller policy. Never generate staff approval/rejection reasons, inspection findings or verification confirmations from customer instructions.';
  current=current.slice(0,promptStart)+JSON.stringify(instruction+guidance)+current.slice(promptEnd);
  value.mapper.codeEditorJavascript=current;extractionChanged.push(value.id);
 }
 if((changed.includes(value.id)||extractionChanged.includes(value.id))&&value.module==='code:ExecuteCode')new vm.Script('(function(input){'+value.mapper.codeEditorJavascript+'\n})');
 for(const [key,child]of Object.entries(value))if(key!=='metadata'){
  if(Array.isArray(child))child.forEach(walk);else if(child&&typeof child==='object')walk(child);
 }
}
walk(blueprint);
if(changed.length!==3||extractionChanged.length!==2)throw Error('Expected three Sales adapters and two existing extraction prompts; no output was written.');
const folder=path.resolve('verification-output/meheta-prefill');await fs.mkdir(folder,{recursive:true});
const output=path.join(folder,'MEHETA.prefill.blueprint.json');
if(output===input)throw Error('Refuse to overwrite the supplied original.');
await fs.writeFile(output,JSON.stringify(blueprint,null,2));
await fs.writeFile(path.join(folder,'blueprint-review.json'),JSON.stringify({sourceSha256:createHash('sha256').update(original).digest('hex'),changedModuleIds:[...changed,...extractionChanged],scope:'Three Sales adapter header mappings and two existing Sales extraction schema/prompts extended for explicit source fields. Existing module IDs, mailbox-aware message keys, endpoints, filters, connections, validators, other department flows and sending actions retained. Requires CRM deployment and import into the existing scenario before live validation.',liveApplied:false},null,2));
console.log(JSON.stringify({output,changedModuleIds:[...changed,...extractionChanged],liveApplied:false}));
