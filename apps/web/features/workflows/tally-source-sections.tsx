'use client';
import {tallySourceSections,tallySourceFieldLabel} from '../../../../public/tally-source-sections.js';
import {describeTallyField,formatTallyField} from '../../../../public/tally-entity-descriptors.js';

export function TallySourceSections({fields,kind}:{fields:Record<string,unknown>;kind:string}){
 const sections=tallySourceSections(fields);
 if(!sections.length)return null;
 return <section className="stack" aria-label="Structured source details"><h3>Details supplied by Tally</h3>
  <p>Source reference only. These values do not change approved CRM prices, credit rules or warehouse availability.</p>
  {sections.map(section=><details key={section.id} className="import-record-advanced"><summary>{section.title} ({section.fields.length})</summary>
   {section.id==='locations'&&<p>Opening allocations and movement quantities are shown as supplied. They are not a verified current balance for each godown.</p>}
   {section.id==='pricing'&&<p>Historical source rates and credit periods require review. Your approved CRM pricing and credit settings remain authoritative for new transactions.</p>}
   <dl className="import-record-grid">{section.fields.map(({key,value})=>{const descriptor=describeTallyField(key,kind);return <div key={key}><dt title={key}>{tallySourceFieldLabel(key)}</dt><dd>{formatTallyField(value,descriptor,fields)}</dd></div>;})}</dl>
  </details>)}
 </section>;
}
