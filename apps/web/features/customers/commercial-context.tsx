'use client';
import Link from 'next/link';
import {useEffect,useMemo,useRef,useState} from 'react';
import {useApi} from '@/lib/api/provider';
import {useScope} from '@/lib/scope';
import {Button,ErrorState,Notice,useAsync} from '@/components/ds';
import {titleCase,formatMoney} from '@/lib/format';
import {customerManagementApi,customerPricePatch,type CustomerPricePatch} from './management-api';

export function CustomerCommercialSummary({customerId,companyId:provided}:{customerId:number;companyId?:string}){
 const api=useApi(),scope=useScope(),companyId=provided||scope.companyId,client=useMemo(()=>customerManagementApi(api,customerId),[api,customerId]);
 const [result]=useAsync(signal=>companyId?Promise.all([client.commercial(companyId,signal),client.classification(companyId,signal)]):Promise.resolve(null),[client,companyId]);
 if(!companyId)return <p className="muted">Select a company to review customer pricing and purchase history.</p>;
 if(result.status==='error')return <ErrorState error={result.error}/>;
 if(result.status!=='ready'||!result.data)return null;
 const [commercial,classification]=result.data;
 return <Notice tone={classification.restriction==='DO_NOT_QUOTE'?'warning':'info'} title={classification.restriction==='DO_NOT_QUOTE'?'Do Not Quote - Owner review required':'Customer commercial context'}><p>Pricing class: {commercial.context.pricingClass?titleCase(commercial.context.pricingClass):'Not classified'} · Purchase-history classification: {classification.classification?titleCase(classification.classification):titleCase(classification.state)}{classification.tier?' · '+titleCase(classification.tier):''}</p>{commercial.context.customerDiscount&&<p>Discount ceiling: {commercial.context.customerDiscount.maximum==null?'Not configured':commercial.context.customerDiscount.maximum+'%'} · Discount category: {commercial.context.customerDiscount.category??'Needs setup'}</p>}<Link href={`/customers/${customerId}`}>Review customer rules and history</Link></Notice>;
}
export type {CustomerPricePatch} from './management-api';
export function CustomerPricingLine({customerId,itemId,quantity,companyId:provided,currentPrice,currentDiscount,onApply}:{customerId?:number|string;itemId?:number|string;quantity:string;companyId?:string;currentPrice?:string;currentDiscount?:string;onApply:(patch:CustomerPricePatch)=>void}){
 const api=useApi(),scope=useScope(),companyId=provided||scope.companyId,[busy,setBusy]=useState(false),[error,setError]=useState<unknown>(),[message,setMessage]=useState('');
 const identityKey=JSON.stringify([customerId,itemId,quantity,companyId]),contextKey=JSON.stringify([identityKey,currentPrice,currentDiscount]),latest=useRef(contextKey);latest.current=contextKey;
 useEffect(()=>{setMessage('');setError(undefined);},[identityKey]);
 useEffect(()=>()=>{latest.current='';},[]);
 return <div className="stack-sm"><Button variant="secondary" disabled={busy||!customerId||!itemId||!quantity||!companyId} onClick={async()=>{setBusy(true);setError(undefined);setMessage('');const requestedContext=latest.current;try{const value=await customerManagementApi(api,Number(customerId)).previewPricing(companyId!,Number(itemId),quantity);if(requestedContext!==latest.current)return;if(value.state==='UNCLASSIFIED'){onApply({customerPricing:undefined,pricingSelection:undefined});setMessage('No customer pricing class is recorded. Existing contract and quotation checks still apply.');return;}const customerDiscount=Boolean(value.context.strategy?.strategy==='CUSTOMER_DISCOUNT'&&!value.source?.contractId);onApply(customerPricePatch(value));setMessage(value.state==='RESOLVED'?(customerDiscount?`Applied reference price ${formatMoney(value.unitPrice||'0')} with no automatic discount. Enter the agreed discount within the customer's approved maximum.`:`Applied ${titleCase(value.context.pricingClass||'customer')} net rate ${formatMoney(value.unitPrice||'0')}.`):(value.minimumUnitPrice?`Manual review: the net unit price must be at least ${formatMoney(value.minimumUnitPrice)} within the approved discount ceiling.`:'Manual-review class recorded; normal price and approval checks remain.'));}catch(e){if(requestedContext===latest.current)setError(e);}finally{setBusy(false);}}}>Apply customer pricing</Button>{message&&<p role="status">{message}</p>}{Boolean(error)&&<ErrorState error={error}/>}</div>;
}
