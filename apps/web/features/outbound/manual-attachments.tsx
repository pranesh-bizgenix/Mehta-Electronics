'use client';

import {useRef,useState,type FormEvent} from 'react';
import {useApi} from '@/lib/api/provider';
import {Button,ErrorState,TextAreaField} from '@/components/ds';

/** Adds supporting files to the existing draft; uploading never sends mail. */
export function ManualAttachments({draftId,expectedFingerprint,onSaved}:{draftId:string;expectedFingerprint?:string;onSaved:()=>void}){
 const api=useApi(),input=useRef<HTMLInputElement>(null);
 const [file,setFile]=useState<File>(),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState<unknown>();
 const upload=async(e:FormEvent)=>{
  e.preventDefault();if(busy||!file||!expectedFingerprint)return;
  setBusy(true);setError(undefined);
  try{
   if(!/\.pdf$/i.test(file.name)||file.size>2*1024*1024||!file.size)throw new Error('Choose a PDF of at most 2 MiB.');
   const base64=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(new Error('The file could not be read. Select it again.'));reader.readAsDataURL(file);});
   await api.data('POST',`/api/v1/messages/drafts/${draftId}/attachments`,{filename:file.name,base64,reason,expectedFingerprint});
   setFile(undefined);setReason('');if(input.current)input.current.value='';onSaved();
  }catch(e){setError(e);}finally{setBusy(false);}
 };
 return <details className="ds-card ds-card-pad"><summary>Attach a supporting PDF manually</summary>
  <form className="stack" onSubmit={e=>void upload(e)}>
   <p className="muted">PDF only, up to 2 MiB per upload and eight attachments per draft. Check the document and recipient before approval. Adding a file returns an approved draft to Draft; it never sends an email.</p>
   <label className="ds-field"><span>Supporting PDF</span><input ref={input} type="file" accept="application/pdf,.pdf" required disabled={busy} onChange={e=>{setFile(e.target.files?.[0]);setError(undefined);}}/></label>
   <TextAreaField label="Attachment reason" rows={2} required minLength={3} maxLength={1000} value={reason} onChange={e=>setReason(e.target.value)}/>
   {Boolean(error)&&<ErrorState error={error}/>}
   <Button type="submit" variant="secondary" busy={busy} disabled={busy||!file||!expectedFingerprint||reason.trim().length<3}>Attach PDF and request re-approval</Button>
  </form>
 </details>;
}
