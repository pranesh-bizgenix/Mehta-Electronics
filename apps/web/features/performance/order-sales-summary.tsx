'use client';
import Link from 'next/link';
import {useEffect,useState} from 'react';
import {Card,ErrorState,Notice} from '@/components/ds';
import {useApi} from '@/lib/api/provider';
import {useSession} from '@/lib/session';
interface Assignment{id:string;basis:string;status:string;shares:{staffId:number;name:string;basisPoints:number}[]}
export function OrderSalesSummary({orderId,ready}:{orderId:number;ready:boolean}){
 const api=useApi(),{state}=useSession(),role=state.kind==='ready'?state.user.role:'',allowed=['OWNER','MANAGER','EXECUTIVE'].includes(role),[value,setValue]=useState<Assignment|null>(),[error,setError]=useState<unknown>();
 useEffect(()=>{setValue(undefined);setError(undefined);if(!allowed)return;const abort=new AbortController();api.data<{assignment:Assignment|null}>('GET',`/api/crm/performance/orders/${orderId}`,undefined,{signal:abort.signal}).then(r=>setValue(r.assignment)).catch(e=>{if(!abort.signal.aborted)setError(e);});return()=>abort.abort();},[api,allowed,orderId]);
 if(!allowed)return null;
 return <Card title="Reviewed salesperson assignment"><div className="stack">{Boolean(error)?<ErrorState error={error}/>:value===undefined?<p>Loading salesperson assignment...</p>:value?<><p>{value.basis==='SALES_ONLY'?'Sales record only; no lead-conversion credit.':'Contribution recorded against the original lead and confirmed order.'}</p>{value.shares.map(s=><p key={s.staffId}>{s.name} · {(s.basisPoints/100).toFixed(2)}%</p>)}{value.status==='SOURCE_REVIEW_REQUIRED'&&<Notice tone="warning">The order changed after this review. Review its contribution evidence again.</Notice>}</>:<p>{ready?'No independently reviewed salesperson assignment is recorded.':'Complete customer PO verification and order approval before assigning reviewed sales credit.'}</p>}{ready&&['OWNER','MANAGER'].includes(role)&&<Link className="ds-button" data-variant="secondary" href={`/reports/performance?orderId=${orderId}&basis=SALES_ONLY`}>Review salesperson assignment</Link>}</div></Card>;
}
