'use client';
import {useEffect,useRef,useState} from 'react';
import {useApi} from '@/lib/api/provider';
import {useSession} from '@/lib/session';
import {newIdempotencyKey} from '@/lib/api/client';
import {Button,Checkbox,ErrorState,SelectField,TextAreaField,TextField} from '@/components/ds';
interface Voucher {id:string;record_key:string;name:string;fields:Record<string,unknown>}
export function ReceiptSourceReconciliation({lotId,companyId,createdBy,reconciled,onSaved}:{lotId:string;companyId:string;createdBy:number;reconciled:boolean;onSaved:()=>void}){
 const api=useApi(),{state,can}=useSession(),[voucher,setVoucher]=useState(''),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState<unknown>(),retry=useRef({body:'',key:''});
 const [search,setSearch]=useState(''),[page,setPage]=useState(1),[vouchers,setVouchers]=useState<Voucher[]>([]),[loading,setLoading]=useState(false),[manual,setManual]=useState(false);
 const owner=state.kind==='ready'&&state.user.role==='OWNER'&&can('rules.manage'),independent=state.kind==='ready'&&state.user.id!==createdBy;
 useEffect(()=>{
  if(!owner||!independent||reconciled||manual){setLoading(false);return;}
  const controller=new AbortController();setLoading(true);setError(undefined);
  const timer=setTimeout(()=>{api.get<{data:Voucher[]}>('/api/v1/tally/visibility/vouchers',{query:{companyId,search,page,pageSize:25},signal:controller.signal}).then(r=>setVouchers(r.data)).catch(e=>{if(!controller.signal.aborted)setError(e);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});},300);
  return()=>{clearTimeout(timer);controller.abort();};
 },[api,companyId,owner,independent,reconciled,manual,search,page]);
 if(!owner)return null;
 if(!reconciled&&!independent)return <p>A different Owner must match the receipt you recorded against Tally.</p>;
 const save=async()=>{setBusy(true);setError(undefined);try{const body={voucherRecordId:voucher.trim(),reason},serialized=JSON.stringify({lotId,...body});if(retry.current.body!==serialized)retry.current={body:serialized,key:newIdempotencyKey()};await api.post(`/api/crm/warehouse/lots/${lotId}/reconcile-source`,{...body,requestKey:retry.current.key});onSaved();}catch(e){setError(e);}finally{setBusy(false);}};
 return <section className="stack"><h3>Match receipt with Tally</h3>{reconciled?<p>This receipt has retained source-reconciliation evidence.</p>:<><p>Select the matching purchase or receipt note. The server matches the item and checks its company, unit, GRN reference, receipt date, accepted quantity and stock snapshot. This confirms an existing balance; it never adds stock again.</p>
 <Checkbox label="Use a retained record ID instead" checked={manual} disabled={busy} onChange={e=>{setManual(e.target.checked);setVoucher('');setLoading(false);setError(undefined);}}/>
 {manual?<TextField label="Retained Tally voucher record ID" value={voucher} disabled={busy} onChange={e=>setVoucher(e.target.value)}/>:<><TextField label="Find Tally receipt by number or reference" value={search} disabled={busy} onChange={e=>{setSearch(e.target.value);setPage(1);setVoucher('');}}/>{loading&&<p role="status">Loading retained Tally vouchers...</p>}<SelectField label="Matching Tally purchase / receipt note" value={voucher} disabled={busy||loading} placeholder="Select the actual receipt" options={vouchers.map(v=>({value:v.id,label:`${String(v.fields['/stored/voucher_type']??'Voucher')} / ${String(v.fields['/stored/voucher_number']??v.name)}`}))} onChange={e=>setVoucher(e.target.value)}/><div className="cluster"><Button variant="secondary" disabled={busy||loading||page<=1} onClick={()=>{setPage(p=>p-1);setVoucher('');}}>Previous receipts</Button><span>Page {page}</span><Button variant="secondary" disabled={busy||loading||vouchers.length<25} onClick={()=>{setPage(p=>p+1);setVoucher('');}}>Next receipts</Button></div></>}
 <TextAreaField label="Independent receipt matching reason" value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/><Button disabled={busy||loading||!voucher.trim()||reason.trim().length<3} onClick={()=>void save()}>{busy?'Checking...':'Verify receipt against Tally'}</Button></>}{Boolean(error)&&<ErrorState error={error}/>}</section>;
}
