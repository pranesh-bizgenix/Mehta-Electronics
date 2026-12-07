'use client';
import {OrderStockEvidenceTable} from './stock-context';
import type {OrderStockEvidence} from './stock-api';
import {useRef,useState} from 'react';
import {useApi} from '@/lib/api/provider';
import {useSession} from '@/lib/session';
import {newIdempotencyKey} from '@/lib/api/client';
import {Button,DataTable,ErrorState,SelectField,TextAreaField,TextField,useAsync} from '@/components/ds';
import styles from './stock-booking.module.css';

interface BookingLine {lineId:number;partCode:string;uom:string;reservedQuantity:string;bookedQuantity:string;pendingQuantity:string;unbookedQuantity:string}
interface Booking {companyId:string;stock?:OrderStockEvidence[];orderId:number;version:number;canBook:boolean;canWait:boolean;booking:{mode:string;deliveryDate:string|null}|null;lines:BookingLine[]}
export function OrderStockBooking({orderId,version,onSaved,showStockEvidence=false}:{orderId:number;version:number;onSaved:()=>void;showStockEvidence?:boolean}){
 const api=useApi(),{can}=useSession(),[state,reload]=useAsync(signal=>api.data<Booking>('GET',`/api/crm/orders/${orderId}/stock-booking`,undefined,{signal,query:{includeStock:showStockEvidence}}),[api,orderId,version,showStockEvidence]);
 const [mode,setMode]=useState('BOOK_AVAILABLE'),[date,setDate]=useState(''),[reason,setReason]=useState(''),[quantities,setQuantities]=useState<Record<number,string>>({}),[busy,setBusy]=useState(false),[error,setError]=useState<unknown>();
 const retry=useRef({body:'',key:''});const data=state.status==='ready'?state.data:null;
 const save=async()=>{if(!data)return;setBusy(true);setError(undefined);try{
  const body={version:data.version,mode,...(mode==='BOOK_AVAILABLE'?{deliveryDate:date}:{}),lines:mode==='WAIT_COMPLETE'?[]:data.lines.filter(l=>quantities[l.lineId]?.trim()).map(l=>({lineId:l.lineId,quantity:quantities[l.lineId].trim()})),reason};
  const serialized=JSON.stringify(body);if(retry.current.body!==serialized)retry.current={body:serialized,key:newIdempotencyKey()};
  await api.post(`/api/crm/orders/${orderId}/stock-booking`,{...body,requestKey:retry.current.key});setQuantities({});reload();onSaved();
 }catch(e){setError(e);}finally{setBusy(false);}};
 return <section className="stack" aria-label="Stock booking"><h3>Stock booking & delivery</h3>
 <p>Book only verified physical stock, or wait without creating a new reservation. Stock is checked again when saving. Existing quotation reservations remain linked to this order.</p>
 {state.status==='error'&&<ErrorState error={state.error} onRetry={reload}/>}
 {data&&<>{showStockEvidence&&data.stock&&<OrderStockEvidenceTable companyId={data.companyId} rows={data.stock}/>}<p>Current choice: {data.booking?.mode==='WAIT_COMPLETE'?'Waiting for complete stock':data.booking?'Available stock booked':'No booking choice saved'}{data.booking?.deliveryDate?` · Delivery: ${data.booking.deliveryDate}`:''}</p>
 <div className={styles.balances}><p className={styles.scrollHint}>Swipe the table sideways to compare all quantities.</p>
 <DataTable<BookingLine> bare id="order-booking-balances" caption="Booked and pending quantities" rows={data.lines} rowKey={l=>l.lineId} columns={[{key:'item',header:'Item',width:'14rem',render:l=><span style={{whiteSpace:'nowrap'}}>{l.partCode}</span>},{key:'pending',header:'Not yet dispatched',numeric:true,render:l=><span style={{whiteSpace:'nowrap'}}>{l.pendingQuantity} {l.uom}</span>},{key:'reserved',header:'Reserved',numeric:true,render:l=><span style={{whiteSpace:'nowrap'}}>{l.reservedQuantity} {l.uom}</span>},{key:'booked',header:'Booked batch remaining',numeric:true,render:l=><span style={{whiteSpace:'nowrap'}}>{l.bookedQuantity} {l.uom}</span>},{key:'unbooked',header:'Not scheduled',numeric:true,render:l=><span style={{whiteSpace:'nowrap'}}>{l.unbookedQuantity} {l.uom}</span>} ]}/></div>
 {can('orders.update')&&(data.canBook||data.canWait)&&<><SelectField label="Fulfilment choice" value={mode} disabled={busy} onChange={e=>setMode(e.target.value)} options={[{value:'BOOK_AVAILABLE',label:'Book available stock'},{value:'WAIT_COMPLETE',label:'Wait for complete stock'}]}/>
 {mode==='BOOK_AVAILABLE'&&<><TextField label="Booked delivery date" type="date" required value={date} disabled={busy} onChange={e=>setDate(e.target.value)}/>{data.lines.map(l=><TextField key={l.lineId} label={`Book quantity · ${l.partCode} (${l.uom})`} inputMode="decimal" value={quantities[l.lineId]??''} disabled={busy} onChange={e=>setQuantities(current=>({...current,[l.lineId]:e.target.value}))}/>)}</>}
 <TextAreaField label="Booking / waiting reason" required value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/><Button disabled={busy||reason.trim().length<3||(mode==='BOOK_AVAILABLE'&&!data.canBook)} onClick={()=>void save()}>{busy?'Saving…':mode==='WAIT_COMPLETE'?'Save waiting choice':'Reserve and schedule'}</Button>{mode==='BOOK_AVAILABLE'&&!data.canBook&&<p>Verify and approve the current order before reserving stock.</p>}<p>Saving a booking invalidates the old order review. Verify and approve the updated order before packing or dispatch.</p></>}</>}
 {Boolean(error)&&<ErrorState error={error}/>}</section>;
}
