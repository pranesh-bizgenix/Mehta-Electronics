'use client';
import {useEffect,useMemo,useState} from 'react';
import Link from 'next/link';
import {Button,Card,ErrorState,Notice,SelectField,TextAreaField,TextField} from '@/components/ds';
import {useApi} from '@/lib/api/provider';
import {useSession} from '@/lib/session';
import {supportApi,type SupportDetail} from './api';
import {supportSalesPrefill} from './prefill';

/** The existing enquiry becomes the single source for the subsequent quotation. */
export function SupportSalesHandoff({detail:d,companyId,onSaved}:{detail:SupportDetail;companyId:string;onSaved:(d:SupportDetail)=>void}){
 const api=useApi(),{can}=useSession(),client=useMemo(()=>supportApi(api,companyId),[api,companyId]);
 const [proposal,setProposal]=useState(()=>supportSalesPrefill(d)),[assigned,setAssigned]=useState(''),[staff,setStaff]=useState<{id:number;name:string}[]>([]),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState<unknown>();
 const linked=d.linked.find(r=>r.kind==='ENQUIRY');
 useEffect(()=>{const ab=new AbortController();client.options(d.customer_id?String(d.customer_id):undefined,undefined,ab.signal).then(o=>{if(ab.signal.aborted)return;setStaff(o.salesStaff??[]);if(o.salesOwnerId)setAssigned(previous=>previous||String(o.salesOwnerId));}).catch(e=>{if(!ab.signal.aborted)setError(e);});return()=>ab.abort();},[client,d.customer_id]);
 const reviewed=['REVIEWED','LINKED'].includes(d.status)&&Boolean(d.customer_id)&&Boolean(d.resolutions.sourceChecked);
 const valid=proposal.lines.length>0&&proposal.lines.every(l=>l.description.trim()&&/^\d{1,14}(?:\.\d{1,6})?$/.test(l.quantity)&&/[1-9]/.test(l.quantity));
 const create=async()=>{if(busy)return;setBusy(true);setError(undefined);try{await client.command(d.id,'cases',{version:d.version,kind:'ENQUIRY',reason,payload:{...proposal,assignedTo:Number(assigned)}});onSaved(await client.detail(d.id));}catch(e){setError(e);}finally{setBusy(false);}};
 return <Card title="Hand product enquiry to Sales"><div className="stack">
 {linked?<><p>This request is already linked to {linked.reference}. Continue there to avoid another enquiry.</p>{can('enquiries.read')&&<Link className="ds-button" data-variant="secondary" href={`/enquiries?open=${linked.id}`}>Open linked sales enquiry</Link>}{can('quotations.create')&&<Link className="ds-button" data-variant="secondary" href={`/quotations/new?enquiry=${linked.id}`}>Prepare quotation from linked enquiry</Link>}</>:<>
 <Notice tone="info">Available source descriptions and quantities are proposed below. Missing quantities need confirmation; no price, quantity or approval is invented. The linked enquiry will prefill the existing quotation form.</Notice>
 {!reviewed&&<Notice tone="warning">Save the correct customer and original-source review before creating the Sales enquiry. You can inspect the proposed fields now.</Notice>}
 {proposal.lines.map((line,i)=><section className="stack" key={i}><TextAreaField label={`Sales requirement ${i+1}`} value={line.description} onChange={e=>setProposal(p=>({...p,lines:p.lines.map((l,n)=>n===i?{...l,description:e.target.value}:l)}))}/><TextField label={`Sales requested quantity ${i+1}`} value={line.quantity} onChange={e=>setProposal(p=>({...p,lines:p.lines.map((l,n)=>n===i?{...l,quantity:e.target.value}:l)}))}/><p>{line.itemId?`Proposed catalogue item #${line.itemId}; Sales must confirm the match.`:'No exact catalogue match. Sales can resolve this in the linked enquiry/quotation.'}</p></section>)}
 <TextAreaField label="Sales handoff notes" value={proposal.notes} onChange={e=>setProposal(p=>({...p,notes:e.target.value}))}/>
 <SelectField label="Responsible salesperson for handoff" value={assigned} options={staff.map(u=>({value:String(u.id),label:u.name}))} placeholder="Choose responsible Sales staff" onChange={e=>setAssigned(e.target.value)}/>
 <TextAreaField label="Sales handoff reason" value={reason} onChange={e=>setReason(e.target.value)}/>
 {can('enquiries.create')?<Button disabled={busy||!reviewed||!valid||!assigned||reason.trim().length<3} onClick={()=>void create()}>Create linked sales enquiry</Button>:<Notice tone="info">A user with Sales enquiry creation access must perform this handoff. Existing role permissions are unchanged.</Notice>}
 </>}{error!==undefined&&<ErrorState error={error}/>}</div></Card>;
}
