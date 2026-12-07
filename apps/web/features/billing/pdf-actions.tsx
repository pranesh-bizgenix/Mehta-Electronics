'use client';
import {useEffect,useRef,useState} from 'react';
import {useApi} from '@/lib/api/provider';
import {Button,ErrorState,Modal,PdfPreview,TextAreaField} from '@/components/ds';
import {validatedPdfBlob} from '../../../../public/pdf-validation.js';
import {DocumentEmailLink} from '@/features/outbound/document-email-link';
export function PdfActions({path,body,filename}:{path:string;body:Record<string,unknown>;filename:string}){
 const api=useApi(),url=useRef('');const [preview,setPreview]=useState(''),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState<unknown>();
 const invoice=path.match(/^\/api\/crm\/billing\/([^/]+)\/pdf$/),order=path.match(/^\/api\/crm\/orders\/([^/]+)\/pdf$/),payment=path.match(/^\/api\/crm\/accounts\/collections\/batches\/([^/]+)\/pdf$/);
 const email=invoice?{purpose:'INVOICE',recordId:invoice[1]}:order?{purpose:'SALES_ORDER',recordId:order[1]}:payment?{purpose:'PAYMENT_CONFIRMATION',recordId:payment[1]}:null;
 useEffect(()=>()=>{if(url.current)URL.revokeObjectURL(url.current);},[]);
 const closePreview=()=>{setPreview('');if(url.current)URL.revokeObjectURL(url.current);url.current='';};
 const run=async(inline:boolean)=>{setBusy(true);setError(undefined);try{const blob=await validatedPdfBlob(await api.file(path,{...body,reason,preview:inline}));if(inline){if(url.current)URL.revokeObjectURL(url.current);url.current=URL.createObjectURL(blob);setPreview(url.current);}else{const downloadUrl=URL.createObjectURL(blob);const a=document.createElement('a');a.href=downloadUrl;a.download=filename;document.body.append(a);a.click();a.remove();window.setTimeout(()=>URL.revokeObjectURL(downloadUrl),60000);}}catch(e){setError(e);}finally{setBusy(false);}};
 return <section className="stack"><TextAreaField label="PDF access reason" required value={reason} onChange={e=>setReason(e.target.value)}/><div className="row"><Button disabled={busy||reason.trim().length<3} onClick={()=>void run(true)}>Preview PDF</Button><Button disabled={busy||reason.trim().length<3} onClick={()=>void run(false)}>Download PDF</Button>{email&&<DocumentEmailLink {...email}/>}</div>{Boolean(error)&&<ErrorState error={error}/>}<Modal size="lg" open={Boolean(preview)} title="PDF preview" onClose={closePreview}>{preview&&<PdfPreview src={preview} filename={filename}/>}</Modal></section>;
}
