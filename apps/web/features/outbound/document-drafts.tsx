'use client';
import {useEffect,useState,type FormEvent} from 'react';
import {useApi} from '@/lib/api/provider';
import {Button,Card,ErrorState,Modal,Notice,SelectField,TextAreaField,TextField,useAsync} from '@/components/ds';

interface MailType{value:string;label:string;department:string}
interface Preview{number:string;department:string;recipients:string[];summary:string;sourceHref:string}
export function DocumentDraftComposer({draftId,expectedFingerprint,onCreated}:{draftId?:string;expectedFingerprint?:string;onCreated:(id:string)=>void}){
 const api=useApi(),[open,setOpen]=useState(false),[purpose,setPurpose]=useState(''),[recordId,setRecordId]=useState(''),[search,setSearch]=useState(''),[recipient,setRecipient]=useState(''),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState<unknown>();
 const [types]=useAsync(signal=>api.data<MailType[]>('GET','/api/v1/messages/document-types',undefined,{signal}),[]);
 useEffect(()=>{if(draftId)return;const p=new URLSearchParams(window.location.search);if(p.get('mailPurpose')&&p.get('recordId')){setPurpose(p.get('mailPurpose')!);setRecordId(p.get('recordId')!);setOpen(true);}},[draftId]);
 const selected=purpose||(types.status==='ready'?types.data[0]?.value:'')||'';
 const [candidates,reloadCandidates]=useAsync(signal=>open&&selected?api.data<{id:string;label:string}[]>('GET','/api/v1/messages/document-candidates',undefined,{query:{purpose:selected,search},signal}):Promise.resolve([]),[open,selected,search]);
 const [preview,reloadPreview]=useAsync(signal=>open&&selected&&recordId?api.data<Preview>('POST','/api/v1/messages/document-preview',{purpose:selected,recordId,reason:'Review document email preparation'},{signal}):Promise.resolve(null),[open,selected,recordId]);
 const send=async(e:FormEvent)=>{e.preventDefault();setBusy(true);setError(undefined);try{
  const result=await api.data<{draftId:string}>('POST',draftId?`/api/v1/messages/drafts/${draftId}/documents`:'/api/v1/messages/document-drafts',{purpose:selected,recordId,...(!draftId?{recipient:recipient||(preview.status==='ready'?preview.data?.recipients[0]:undefined)}:{expectedFingerprint}),reason});
  setOpen(false);onCreated(result.draftId);
 }catch(e){setError(e);}finally{setBusy(false);}};
 const form=<Modal open={open} title={draftId?'Attach verified CRM documents':'Prepare document email'} size="lg" onClose={()=>!busy&&setOpen(false)} footer={<><Button variant="ghost" disabled={busy} onClick={()=>setOpen(false)}>Cancel</Button><Button type="submit" form={draftId?'attach-document-draft':'prepare-document-draft'} busy={busy} disabled={busy||reason.trim().length<3||preview.status!=='ready'||!preview.data||!draftId&&!preview.data.recipients.length}>{draftId?'Attach and request re-approval':'Generate and save draft'}</Button></>}>
  <form id={draftId?'attach-document-draft':'prepare-document-draft'} className="stack" onSubmit={e=>void send(e)}>
   <Notice tone="info">The CRM uses the saved, approved record and its PDF. OpenAI formats the message; a person still reviews, approves and sends it. A source change blocks the old draft.</Notice>
   <SelectField label="Email purpose" value={selected} options={types.status==='ready'?types.data:[]} onChange={e=>{setPurpose(e.target.value);setRecordId('');setRecipient('');setSearch('');setError(undefined);}}/>
   <TextField label="Find document" value={search} onChange={e=>setSearch(e.target.value)} hint="Search by document number or customer/supplier name. Up to 50 matching records are shown."/>
   <SelectField label="Saved document" required value={recordId} placeholder="Choose a document" options={[...(candidates.status==='ready'?candidates.data.map(c=>({value:c.id,label:c.label})):[]),...(recordId&&preview.status==='ready'&&preview.data&&(candidates.status!=='ready'||!candidates.data.some(c=>c.id===recordId))?[{value:recordId,label:preview.data.number}]:[])]} onChange={e=>{setRecordId(e.target.value);setRecipient('');setError(undefined);}}/>
   {candidates.status==='error'&&<ErrorState error={candidates.error} onRetry={reloadCandidates}/>}
   {preview.status==='error'&&<ErrorState error={preview.error} onRetry={reloadPreview}/>}
   {preview.status==='ready'&&preview.data&&<><p className="muted">{preview.data.summary}</p>{!draftId&&<SelectField label="Registered recipient" required value={recipient||preview.data.recipients[0]||''} placeholder="No registered email — update the existing contact first" options={preview.data.recipients.map(email=>({value:email,label:email}))} onChange={e=>setRecipient(e.target.value)}/>}</>}
   <TextAreaField label="Preparation reason" required minLength={3} maxLength={1000} value={reason} onChange={e=>setReason(e.target.value)}/>
   {types.status==='error'&&<ErrorState error={types.error}/>}{Boolean(error)&&<ErrorState error={error}/>}
  </form>
 </Modal>;
 return draftId?<><Button variant="secondary" onClick={()=>setOpen(true)}>Attach CRM documents</Button>{form}</>:<><Card title="Prepare an email with business documents"><div className="cluster-between"><p>Choose an approved quotation, order, supplier document, invoice, dispatch or verified payment record.</p><Button variant="secondary" icon="mail" disabled={types.status!=='ready'||!types.data.length} onClick={()=>setOpen(true)}>Prepare document email</Button></div></Card>{form}</>;
}
