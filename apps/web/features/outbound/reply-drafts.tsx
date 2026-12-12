'use client';

import {useEffect,useState,type FormEvent} from 'react';
import Link from 'next/link';
import {useApi} from '@/lib/api/provider';
import {useSession} from '@/lib/session';
import {useScope} from '@/lib/scope';
import {Button,Card,Checkbox,ErrorState,Modal,Notice,SelectField,TextAreaField,TextField,useAsync} from '@/components/ds';

const departments=[{value:'SALES',label:'Sales',permission:'sales_intake.read'},{value:'OPERATIONS',label:'Operations',permission:'operations.read'},{value:'ACCOUNTS',label:'Accounts',permission:'collections.read'},{value:'CUSTOMER_SUPPORT',label:'Customer Support',permission:'operations.read'}];
const missingFieldOptions=['PO number','PO date','Company name','Billing address','Delivery address','GST number','Contact person','Email','Phone number','Item description','Product code','HSN/SAC code','Quantity','Unit of measurement','Unit price','Discount','GST rate','Taxable amount','PO total','Delivery date','Payment terms','Other terms','Supporting document'];
export interface EditableReply {id:string;category?:string;documentContext?:unknown;subject:string;body:string;recipients:string[];cc?:string[];contentFingerprint?:string;replyContext?:{phase:string}}
interface Source {id:string;customer_id:number|null;customer_name:string|null;status:string;version:number;reference?:string;initialReplyOwner?:'MAKE'|'CRM';correction_order_id?:number|null}

export function ReplyDraftComposer({onCreated}:{onCreated:(id:string)=>void}){
 const api=useApi(),{can}=useSession(),{companyId}=useScope();
 const choices=departments.filter(d=>can(d.permission));
 const [open,setOpen]=useState(false),[department,setDepartment]=useState(''),[source,setSource]=useState(''),[phase,setPhase]=useState('ACKNOWLEDGEMENT'),[proposal,setProposal]=useState(''),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState<unknown>();
 const selectedDepartment=department||choices[0]?.value||'';
 const [kind,setKind]=useState('STANDARD'),[missingFields,setMissingFields]=useState<string[]>([]);
 useEffect(()=>{const q=new URLSearchParams(window.location.search),d=q.get('department'),id=q.get('intakeId');if(d&&id&&departments.some(v=>v.value===d)){setDepartment(d);setSource(id);setPhase('RESPONSE');setOpen(true);}},[]);
 const [sources,reloadSources]=useAsync(signal=>open&&companyId&&selectedDepartment?api.data<Source[]>('GET','/api/v1/messages/reply-sources',undefined,{query:{companyId,department:selectedDepartment},signal}):Promise.resolve([]),[open,companyId,selectedDepartment]);
 const makeOwned=sources.status==='ready'&&sources.data.find(row=>row.id===source)?.initialReplyOwner==='MAKE';
 useEffect(()=>{if(makeOwned&&phase==='ACKNOWLEDGEMENT')setPhase('RESPONSE');},[makeOwned,phase]);
 const submit=async(e:FormEvent)=>{e.preventDefault();setBusy(true);setError(undefined);try{
  const data=await api.data<{draftId:string|null;blockedBy?:string[]}>('POST','/api/v1/messages/reply-drafts',{department:selectedDepartment,companyId,intakeId:source,phase,...(phase==='RESPONSE'?{kind,...(kind==='MISSING_INFORMATION'?{missingFields}:kind==='PO_CORRECTION'?{}:{proposal}),standardize:true}:{}),reason});
  if(!data.draftId)throw Error(data.blockedBy?.join(' ')||'Review the source email and match its customer before preparing a reply.');
  setOpen(false);setSource('');setProposal('');setReason('');onCreated(data.draftId);
 }catch(e){setError(e);}finally{setBusy(false);}};
 return <>
  <Card title="Prepare a source-linked reply"><div className="cluster-between"><p>Choose a received request. Its original sender and mailbox stay linked to the draft for review and delivery.</p><Button icon="plus" disabled={!companyId||!choices.length} onClick={()=>{setError(undefined);setOpen(true);}}>Prepare reply</Button></div>{!companyId&&<p className="muted">Select the company in the header first.</p>}</Card>
  <Modal open={open} title="Prepare reply draft" onClose={()=>!busy&&setOpen(false)} footer={<><Button variant="ghost" disabled={busy} onClick={()=>setOpen(false)}>Cancel</Button><Button type="submit" form="reply-draft-source" disabled={busy||!companyId||!selectedDepartment||!source||reason.trim().length<3||phase==='RESPONSE'&&(kind==='MISSING_INFORMATION'?!missingFields.length:kind==='STANDARD'&&!proposal.trim())||sources.status!=='ready'} busy={busy}>{phase==='RESPONSE'?'Generate draft':'Save to Outbound drafts'}</Button></>}>
   <form id="reply-draft-source" className="stack" onSubmit={e=>void submit(e)}>
    <Notice tone="info">{phase==='RESPONSE'?(kind==='PO_CORRECTION'?'Prepare a request to correct the PO using its saved comparison. A different person must approve the draft before sending.':'Write your answer in English or Hinglish. OpenAI will format it for review; it will not send it. You can approve your own manual reply if you are assigned to this department request.'):'This saves the existing receipt acknowledgement only. Its independent approval checks remain unchanged.'}</Notice>
    <SelectField label="Department" required value={selectedDepartment} options={choices} onChange={e=>{setDepartment(e.target.value);setSource('');setKind('STANDARD');}}/>
    <SelectField label="Received request" required value={source} placeholder={sources.status==='loading'?'Loading requests…':'Choose a source request'} options={sources.status==='ready'?sources.data.filter(s=>!['CANCELLED','REJECTED'].includes(s.status)).map(s=>({value:s.id,label:`${s.reference||s.id.slice(0,8)} · ${s.customer_name||'Customer needs matching'} · ${s.status.replaceAll('_',' ')}`})):[]} onChange={e=>{setSource(e.target.value);setKind('STANDARD');}}/>
    {sources.status==='error'&&<ErrorState error={sources.error} onRetry={reloadSources}/>}
    {makeOwned&&<Notice tone="info">Make handles the initial acknowledgement or automated answer for this request. Write a staff follow-up only for a new reviewed update; do not repeat that automated message.</Notice>}
    <SelectField label="Reply type" value={phase} options={[...(!makeOwned?[{value:'ACKNOWLEDGEMENT',label:'Receipt acknowledgement'}]:[]),{value:'RESPONSE',label:makeOwned?'New staff follow-up':'Reviewed response'}]} onChange={e=>setPhase(e.target.value)}/>
    {phase==='RESPONSE'&&<>
     <SelectField label="Response purpose" value={kind} options={[{value:'STANDARD',label:'Reviewed answer / Customer Support response'},{value:'MISSING_INFORMATION',label:'Ask for missing information'},...(selectedDepartment==='SALES'&&sources.status==='ready'&&sources.data.find(row=>row.id===source)?.correction_order_id?[{value:'PO_CORRECTION',label:'Request corrected customer PO'}]:[])]} onChange={e=>setKind(e.target.value)}/>
     {kind==='MISSING_INFORMATION'?<fieldset className="stack-sm"><legend>Details to request</legend><Notice tone="info">This uses a clarification template and a different approver. It cannot confirm a commercial decision.</Notice>{missingFieldOptions.map(field=><Checkbox key={field} label={field} checked={missingFields.includes(field)} onChange={e=>setMissingFields(values=>e.target.checked?[...values,field]:values.filter(v=>v!==field))}/>)}</fieldset>:kind==='PO_CORRECTION'?<Notice tone="info" title="Request a corrected PO">The draft will list differences from the saved PO and its current approved quotation. Review it in Outbound Drafts. A different person must approve it before sending; the PO, prices and stock remain unchanged.</Notice>:<TextAreaField label="Your reply (English or Hinglish)" required rows={6} maxLength={50000} value={proposal} onChange={e=>setProposal(e.target.value)} hint="Include only facts you have verified. Review the generated draft before approving."/>}
    </>}
    <TextAreaField label="Preparation reason" required minLength={3} maxLength={1000} value={reason} onChange={e=>setReason(e.target.value)}/>
    {Boolean(error)&&<ErrorState error={error}/>}
   </form>
  </Modal>
 </>;
}

export function SourceReplyLink({department,intakeId,companyId,assignedTo,backupOwnerId}:{department:string;intakeId:string;companyId:string;assignedTo:number|null;backupOwnerId?:number|null}){
 const {can,state}=useSession();if(!can('outbound.read')||state.kind!=='ready')return null;
 const administrator=state.user.role==='OWNER'||state.user.role==='ADMIN'&&can('outbound.approve');
 if(!administrator&&![assignedTo,backupOwnerId].includes(state.user.id))return null;
 const query=new URLSearchParams({department,intakeId,companyId});
 return <Link className="ds-button" data-variant="secondary" href={'/messages?'+query}>Prepare reply in Outbound drafts</Link>;
}

export function ExcludedReplyAddresses(){
 const api=useApi(),[revision,setRevision]=useState(0),[address,setAddress]=useState(''),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState<unknown>();
 const [items]=useAsync(signal=>api.data<{address:string;reason:string;active:boolean}[]>('GET','/api/v1/messages/recipient-exclusions',undefined,{signal}),[revision]);
 const save=async(active:boolean,email=address)=>{setBusy(true);setError(undefined);try{await api.data('POST','/api/v1/messages/recipient-exclusions',{address:email,active,reason});setRevision(v=>v+1);setAddress('');setReason('');}catch(e){setError(e);}finally{setBusy(false);}};
 return <Card title="Bank and excluded recipients"><div className="stack"><p>Excluded senders do not create automated reply drafts. Sending to an excluded address in To or CC is blocked.</p>
  <div className="grid-2"><TextField label="Excluded email address" type="email" value={address} onChange={e=>setAddress(e.target.value)}/><TextField label="Exclusion change reason" value={reason} minLength={3} maxLength={1000} onChange={e=>setReason(e.target.value)}/></div>
  <Button variant="secondary" disabled={busy||!address||reason.trim().length<3} onClick={()=>void save(true)}>Block address</Button>
  {items.status==='ready'&&items.data.filter(i=>i.active).map(i=><div className="cluster-between" key={i.address}><span>{i.address} · {i.reason}</span><Button variant="ghost" disabled={busy||reason.trim().length<3} onClick={()=>void save(false,i.address)}>Remove exclusion</Button></div>)}
  {items.status==='error'&&<ErrorState error={items.error}/>} {Boolean(error)&&<ErrorState error={error}/>}
 </div></Card>;
}

export function ReplyDraftEditor({draft,onClose,onSaved}:{draft:EditableReply|null;onClose:()=>void;onSaved:()=>void}){
 return draft?<ReplyEditorForm key={draft.id+':'+draft.contentFingerprint} draft={draft} onClose={onClose} onSaved={onSaved}/>:null;
}
function ReplyEditorForm({draft,onClose,onSaved}:{draft:EditableReply;onClose:()=>void;onSaved:()=>void}){
 const api=useApi(),[to,setTo]=useState(draft.recipients.join(', ')),[cc,setCc]=useState((draft.cc||[]).join(', ')),[subject,setSubject]=useState(draft.subject),[body,setBody]=useState(draft.body),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState<unknown>();
 const [standardize,setStandardize]=useState(false);
 const addresses=(value:string)=>value.split(',').map(v=>v.trim()).filter(Boolean);
 const submit=async(e:FormEvent)=>{e.preventDefault();setBusy(true);setError(undefined);try{await api.data('PUT',`/api/v1/messages/drafts/${draft.id}`,{recipients:addresses(to),cc:addresses(cc),subject,body,reason,expectedFingerprint:draft.contentFingerprint,standardize});onSaved();onClose();}catch(e){setError(e);}finally{setBusy(false);}};
 return <Modal open title="Edit reply draft" size="lg" onClose={()=>!busy&&onClose()} footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button form="edit-reply-draft" type="submit" busy={busy} disabled={reason.trim().length<3}>Save changes</Button></>}><form id="edit-reply-draft" className="stack" onSubmit={e=>void submit(e)}>
  <Notice tone="info">Editing removes the previous approval. Recipients and CC must be registered to the linked customer.</Notice>
  <TextField label="To" required value={to} onChange={e=>setTo(e.target.value)} hint="Separate multiple email addresses with commas."/>
  <TextField label="CC" value={cc} onChange={e=>setCc(e.target.value)}/>
  <TextField label="Subject" required maxLength={300} value={subject} onChange={e=>setSubject(e.target.value)}/>
  <TextAreaField label="Reply text" disabled={draft.category==='missing_information'} required rows={10} maxLength={50000} value={body} onChange={e=>setBody(e.target.value)}/>
  {(draft.replyContext?.phase==='RESPONSE'||Boolean(draft.documentContext))&&draft.category!=='missing_information'&&<Checkbox label="Standardise my reply with OpenAI before saving" checked={standardize} onChange={e=>setStandardize(e.target.checked)}/>}
  <TextAreaField label="Change reason" required minLength={3} maxLength={1000} value={reason} onChange={e=>setReason(e.target.value)}/>
  {Boolean(error)&&<ErrorState error={error}/>}
 </form></Modal>;
}
