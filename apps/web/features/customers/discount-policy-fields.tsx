'use client';
import {Notice,SelectField,TextField} from '@/components/ds';
import type {DiscountPolicy} from './management-api';
const names=['favorite','too much favorite','too too much favorite'] as const;
export function DiscountPolicyFields({value,onChange,disabled=false}:{value?:DiscountPolicy;disabled?:boolean;onChange:(value:DiscountPolicy)=>void}){
 const rows=names.map(name=>value?.categories.find(r=>r.name===name)??{name,minimum:'',maximum:''});
 const update=(patch:Partial<DiscountPolicy>)=>onChange({unit:value?.unit??'',basis:value?.basis??'',categories:rows,...patch});
 return <details className="stack"><summary>Customer discounts and favorite categories</summary>
  <Notice>The maximum is a ceiling, not an automatic discount. When these rules are configured, every customer needs an admin-set ceiling and an approved reference level. Fixed net rates and exclusive contracts stay fixed; an excessive built-in discount holds the quotation for correction. Purchase-history tiers are separate.</Notice>
  <SelectField disabled={disabled} label="Customer discount unit" value={value?.unit??''} placeholder="Select the approved unit" options={[{value:'PERCENT',label:'Percentage'}]} onChange={e=>update({unit:e.target.value as DiscountPolicy['unit']})}/>
  <SelectField disabled={disabled} label="Customer discount price basis" value={value?.basis??''} placeholder="Select the approved price basis" options={[{value:'APPROVED_LIST_PRICE',label:'Gross item price from the approved dated list and quantity tier'}]} onChange={e=>update({basis:e.target.value as DiscountPolicy['basis']})}/>
  <p>Confirm the supported unit and price basis with the client before saving. No ranges are assumed. Cover 0 to 100 without gaps or overlaps; a shared boundary belongs to the next range and 100 belongs to the last range. Item-specific exceptions are not assumed.</p>
  {rows.map((r,i)=><fieldset className="stack-sm" key={r.name}><legend>{r.name}</legend><div className="grid-2"><TextField disabled={disabled} label={`${r.name}: minimum discount %`} inputMode="decimal" value={r.minimum} onChange={e=>update({categories:rows.map((v,j)=>j===i?{...v,minimum:e.target.value}:v)})}/><TextField disabled={disabled} label={`${r.name}: maximum discount %`} inputMode="decimal" value={r.maximum} onChange={e=>update({categories:rows.map((v,j)=>j===i?{...v,maximum:e.target.value}:v)})}/></div></fieldset>)}
 </details>;
}
