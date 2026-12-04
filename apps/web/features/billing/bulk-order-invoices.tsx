'use client';
import {useRef,useState} from 'react';
import {useApi} from '@/lib/api/provider';
import {newIdempotencyKey,type Pagination} from '@/lib/api/client';
import {Button,Checkbox,DataTable,ErrorState,Modal,Notice,TextAreaField,TextField} from '@/components/ds';
import {PdfActions} from './pdf-actions';

interface Candidate {id:number;order_number:string;customer_name:string;version:number;status:string;bill_to:string|null;ship_to:string|null;eligible:boolean;blocker?:string;dispatches?:number;total?:string}
interface Result {orderId:number;status:'READY'|'BLOCKED';invoiceId?:string;invoiceStatus?:string;version?:number;total?:string;message?:string}
export function BulkOrderInvoices({onCreated,onOpenInvoice}:{onCreated:()=>void;onOpenInvoice:(id:string)=>void}){
 const api=useApi(),[open,setOpen]=useState(false),[rows,setRows]=useState<Candidate[]>([]),[pagination,setPagination]=useState<Pagination>(),[search,setSearch]=useState(''),[selected,setSelected]=useState<Record<number,{billTo:string;shipTo:string}>>({}),[date,setDate]=useState(''),[reason,setReason]=useState(''),[results,setResults]=useState<Result[]>([]),[loading,setLoading]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState<unknown>();
 const key=useRef(newIdempotencyKey()),epoch=useRef(0),selection=Object.keys(selected);
 async function load(page=1,query=search){const n=++epoch.current;setLoading(true);setError(undefined);try{const r=await api.get<{data:Candidate[];pagination:Pagination}>('/api/crm/billing/order-candidates',{query:{page,search:query}});if(n===epoch.current){setRows(r.data);setPagination(r.pagination);setSelected({});setResults([]);key.current=newIdempotencyKey();}}catch(e){if(n===epoch.current)setError(e);}finally{if(n===epoch.current)setLoading(false);}}
 function resetResult(){setResults([]);key.current=newIdempotencyKey();}
 async function generate(){if(busy)return;setBusy(true);setError(undefined);try{const r=await api.data<{results:Result[]}>('POST','/api/crm/billing/order-batch',{requestKey:key.current,date,reason,orders:rows.filter(r=>selected[r.id]).map(r=>({id:r.id,version:r.version,...selected[r.id]}))});setResults(r.results);onCreated();}catch(e){setError(e);}finally{setBusy(false);}}
 return <><Button variant="secondary" onClick={()=>{setOpen(true);setDate(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()));setReason('');void load(1);}}>Bulk invoices from sales orders</Button>
 <Modal size="lg" open={open} title="Separate invoice for each sales order" onClose={()=>{if(!busy){epoch.current++;setOpen(false);}}}><div className="stack">
  <Notice tone="info" title="One draft per selected order">Only recorded, unbilled dispatch quantities are included. Pending quantities stay uninvoiced. Existing independent approval, invoice numbering, GST checks and PDF format apply; nothing is issued or emailed automatically.</Notice>
  <form className="row" onSubmit={e=>{e.preventDefault();void load(1);}}><TextField label="Find order or customer" value={search} onChange={e=>setSearch(e.target.value)} disabled={busy}/><Button type="submit" variant="secondary" disabled={busy||loading}>Search orders</Button></form>
  <DataTable<Candidate> id="bulk-order-invoices" caption="Sales orders for invoicing" rows={rows} loading={loading} rowKey={r=>r.id} pagination={pagination} onPage={p=>void load(p)} columns={[
   {key:'select',header:'Select',render:r=><Checkbox label={`Select ${r.order_number}`} checked={Boolean(selected[r.id])} disabled={busy||!r.eligible||loading} onChange={e=>{resetResult();setSelected(v=>{const next={...v};if(e.target.checked)next[r.id]={billTo:r.bill_to||'',shipTo:r.ship_to||''};else delete next[r.id];return next;});}}/>},
   {key:'order',header:'Sales order',render:r=>r.order_number},{key:'customer',header:'Customer',render:r=>r.customer_name},
   {key:'amount',header:'Unbilled amount (INR)',render:r=>r.total||'—'},
   {key:'checks',header:'Availability',render:r=>r.eligible?`${r.dispatches} unbilled dispatch(es)`:r.blocker||'Needs review'}]}/>
  {selection.length>0&&<><TextField label="Invoice date for selected orders" type="date" required value={date} disabled={busy} onChange={e=>{setDate(e.target.value);resetResult();}}/>
   {rows.filter(r=>selected[r.id]).map(r=><section className="ds-card ds-card-pad stack" key={r.id}><strong>{r.order_number} · {r.customer_name}</strong><TextAreaField label={`Bill-to address for ${r.order_number}`} required value={selected[r.id].billTo} disabled={busy} onChange={e=>{resetResult();setSelected(v=>({...v,[r.id]:{...v[r.id],billTo:e.target.value}}));}}/><TextAreaField label={`Ship-to address for ${r.order_number}`} required value={selected[r.id].shipTo} disabled={busy} onChange={e=>{resetResult();setSelected(v=>({...v,[r.id]:{...v[r.id],shipTo:e.target.value}}));}}/></section>)}
   <TextAreaField label="Bulk invoice reason" required value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/><Button busy={busy} disabled={loading||!date||reason.trim().length<3||Boolean(results.length)||selection.some(id=>!selected[Number(id)].billTo.trim()||!selected[Number(id)].shipTo.trim())} onClick={()=>void generate()}>Generate {selection.length} separate invoice drafts</Button></>}
  {results.map(r=><section className="ds-card ds-card-pad stack" key={r.orderId}><strong>{rows.find(row=>row.id===r.orderId)?.order_number||`Order ${r.orderId}`}</strong>{r.status==='READY'&&r.invoiceId?<><p>{r.invoiceStatus} · INR {r.total}. Invoice number is assigned only when issued.</p><Button variant="secondary" onClick={()=>{setOpen(false);onOpenInvoice(r.invoiceId!);}}>Open invoice for review and approval</Button><PdfActions path={`/api/crm/billing/${r.invoiceId}/pdf`} body={{version:r.version}} filename={`invoice-order-${r.orderId}.pdf`}/></>:<p>{r.message}</p>}</section>)}
  {Boolean(error)&&<ErrorState error={error}/>}
 </div></Modal></>;
}
