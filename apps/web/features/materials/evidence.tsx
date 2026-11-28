'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {Button,Card,DataTable,ErrorState,SelectField,TextAreaField,TextField} from '@/components/ds';
import {useApi} from '@/lib/api/provider';
import {newIdempotencyKey,type Pagination} from '@/lib/api/client';
import {useSession} from '@/lib/session';
import {formatDateTime,titleCase} from '@/lib/format';
import type {MaterialDetail} from './api';

interface Evidence {id:string;event_id:string|null;kind:string;name:string;size:number;status:string;version:number;created_by:number;created_at:string;archive_reason:string|null}
const kinds=['RECEIPT_PHOTO','INSPECTION_REPORT','SUPPLIER_ACK','DELIVERY_PROOF','OTHER'];
const original=(file:File)=>new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(new Error('The selected file could not be read.'));reader.onload=()=>resolve(String(reader.result).split(',')[1]||'');reader.readAsDataURL(file);});

export function MaterialEvidenceFiles({detail,reloadCase}:{detail:MaterialDetail;reloadCase:()=>void}){
 const api=useApi(),{state,can}=useSession(),base=`/api/crm/support/materials/${detail.row.id}/evidence`;
 const [result,setResult]=useState<{data:Evidence[];pagination:Pagination}>(),[page,setPage]=useState(1),[kind,setKind]=useState(''),[eventId,setEventId]=useState(''),[file,setFile]=useState<File>(),[revision,setRevision]=useState(0),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState<unknown>(),[notice,setNotice]=useState('');
 const retry=useRef({body:'',key:''}),downloadUrl=useRef(''),open=!['CLOSED','CANCELLED'].includes(detail.row.status);
 const refresh=useCallback(async()=>setResult(await api.get(base,{query:{page}})),[api,base,page]);
 useEffect(()=>{const abort=new AbortController();api.get<NonNullable<typeof result>>(base,{query:{page},signal:abort.signal}).then(setResult).catch(e=>{if(!abort.signal.aborted)setError(e);});return()=>abort.abort();},[api,base,page]);
 useEffect(()=>()=>{if(downloadUrl.current)URL.revokeObjectURL(downloadUrl.current);},[]);
 const run=async(action:()=>Promise<void>)=>{if(busy)return;setBusy(true);setError(undefined);setNotice('');try{await action();await refresh();}catch(e){setError(e);}finally{setBusy(false);}};
 const upload=()=>run(async()=>{
  if(!file||file.size<1||file.size>2*1024*1024)throw new Error('Choose a PDF, PNG or JPEG no larger than 2 MB.');
  const body={version:detail.row.version,kind,...(eventId?{eventId}:{}),file:{name:file.name,base64:await original(file)},reason},serialized=JSON.stringify(body);
  if(retry.current.body!==serialized)retry.current={body:serialized,key:newIdempotencyKey()};
  await api.post(base,{...body,requestKey:retry.current.key});setFile(undefined);setRevision(n=>n+1);retry.current={body:'',key:''};setNotice('Original evidence retained against this material case.');
 });
 const download=(row:Evidence)=>run(async()=>{const blob=await api.file(`${base}/${row.id}/download`,{reason});if(downloadUrl.current)URL.revokeObjectURL(downloadUrl.current);downloadUrl.current=URL.createObjectURL(blob);const a=document.createElement('a');a.href=downloadUrl.current;a.download=row.name;a.click();setNotice('Evidence download recorded in the existing audit history.');});
 const archive=(row:Evidence)=>run(async()=>{await api.post(`${base}/${row.id}/archive`,{version:row.version,caseVersion:detail.row.version,reason});setNotice('Evidence archived after independent review; the original file remains available in history.');});
 return <Card title="Original photos and documents"><div className="stack">
  <p>Keep receipt photos, inspection reports, supplier acknowledgements and delivery proof with this case. PDF, PNG and JPEG files up to 2 MB are retained as originals. Uploading a file does not approve the claim or confirm delivery.</p>
  <TextAreaField label="Evidence access or change reason" required value={reason} onChange={e=>setReason(e.target.value)} maxLength={1000}/>
  {open&&can('operations.write')&&<form className="stack" onSubmit={e=>{e.preventDefault();void upload();}}>
   <SelectField label="Evidence type" required value={kind} placeholder="Choose evidence type" options={kinds.map(value=>({value,label:titleCase(value)}))} onChange={e=>setKind(e.target.value)}/>
   <SelectField label="Related material movement (optional)" value={eventId} placeholder="Whole case" options={detail.events.map(e=>({value:e.id,label:titleCase(e.action)+' | '+formatDateTime(e.created_at)}))} onChange={e=>setEventId(e.target.value)}/>
   <TextField key={revision} label="Original evidence file" type="file" accept="application/pdf,image/png,image/jpeg" required onChange={e=>setFile(e.target.files?.[0])}/>
   <Button type="submit" busy={busy} disabled={!file||!kind||reason.trim().length<3}>Retain original evidence</Button>
  </form>}
  {Boolean(error)&&<ErrorState error={error}/>} {notice&&<p role="status">{notice}</p>}
  <DataTable<Evidence> id="material-original-evidence" caption="Retained original evidence" rows={result?.data} loading={!result} rowKey={r=>r.id} pagination={result?.pagination} onPage={setPage} columns={[
   {key:'name',header:'File',render:r=><span>{r.name}<br/>{titleCase(r.kind)} | {Math.ceil(r.size/1024)} KB</span>},
   {key:'recorded',header:'Recorded',render:r=>formatDateTime(r.created_at)},
   {key:'status',header:'History',render:r=><span>{titleCase(r.status)}{r.archive_reason&&<><br/>{r.archive_reason}</>}</span>},
   {key:'actions',header:'Actions',render:r=><div className="row"><Button variant="secondary" disabled={busy||reason.trim().length<3} onClick={()=>void download(r)}>Download original</Button>{open&&r.status==='ACTIVE'&&can('operations.write')&&can('operations.approve')&&state.kind==='ready'&&state.user.id!==r.created_by&&<Button variant="secondary" disabled={busy||reason.trim().length<3} onClick={()=>void archive(r)}>Archive after review</Button>}</div>}
  ]}/>
  <Button variant="secondary" disabled={busy} onClick={reloadCase}>Reload material case</Button>
 </div></Card>;
}
