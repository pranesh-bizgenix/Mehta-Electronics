import {s,validate} from '../../core/schema.js';

// A completion is an operational fact, not a quotation, received PO or approval.
// Read the existing order/shipment/event records rather than maintaining a second counter.
export function completionWindow(periodDays,now=new Date()){
 if(periodDays!==null)validate(s.int({min:1,max:36500}),periodDays);
 if(!(now instanceof Date)||!Number.isFinite(now.valueOf()))throw new TypeError('A valid evaluation timestamp is required.');
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
 const start=new Date(today+'T00:00:00.000Z');
 if(periodDays!==null)start.setUTCDate(start.getUTCDate()-(periodDays-1));
 return {from:periodDays===null?null:start.toISOString().slice(0,10),through:now.toISOString(),timezone:'Asia/Kolkata'};
}

const history=`WITH completed AS (
 SELECT w.sales_order_id,w.customer_id,o.order_number,
 nullif(btrim(w.public_snapshot->>'companyId'),'') AS company_id,
 evidence.completed_at,
 (o.status='COMPLETED' AND evidence.completed_at IS NOT NULL AND evidence.completed_at<=?::timestamptz
  AND EXISTS(SELECT 1 FROM crm_shipments s WHERE s.sales_order_id=w.sales_order_id)
  AND NOT EXISTS(SELECT 1 FROM crm_shipments s WHERE s.sales_order_id=w.sales_order_id AND s.status<>'DELIVERED')) AS verified
 FROM crm_order_workflows w JOIN sales_orders o ON o.id=w.sales_order_id
 LEFT JOIN LATERAL (SELECT max(e.created_at) AS completed_at FROM crm_order_events e WHERE e.sales_order_id=w.sales_order_id AND e.action='DELIVERED') evidence ON true
 WHERE w.customer_id=ANY(?::integer[]) AND w.status='DELIVERED' AND NOT o.is_deleted
), eligible AS (
 SELECT * FROM completed WHERE verified AND (?::date IS NULL OR (completed_at AT TIME ZONE 'Asia/Kolkata')::date>=?::date)
) `;

export async function completedOrderHistory(db,{customerIds,companyId,periodDays,now=new Date(),page=1,includeRecords=false}){
 validate(s.uuid(),companyId);validate(s.array(s.id(),{min:1,max:10000}),customerIds);validate(s.int({min:1,max:100000}),page);
 const window=completionWindow(periodDays,now),args=[window.through,customerIds,window.from,window.from];
 const summary=await db.prepare(history+`SELECT
 (SELECT count(*)::integer FROM eligible WHERE company_id=?) AS count,
 (SELECT count(*)::integer FROM completed WHERE company_id IS NULL AND (NOT verified OR ?::date IS NULL OR (completed_at AT TIME ZONE 'Asia/Kolkata')::date>=?::date)) AS unscoped,
 (SELECT count(*)::integer FROM completed WHERE company_id=? AND NOT verified) AS missing`).get(...args,companyId,window.from,window.from,companyId);
 const records=includeRecords?await db.prepare(history+`SELECT sales_order_id AS id,customer_id,order_number,completed_at,
 CASE WHEN company_id IS NULL THEN 'COMPANY_SCOPE_REQUIRED' WHEN completed_at IS NULL THEN 'DELIVERY_EVENT_REQUIRED'
 WHEN completed_at>?::timestamptz THEN 'FUTURE_DELIVERY_DATE' WHEN NOT verified THEN 'DELIVERY_STATUS_REVIEW_REQUIRED' ELSE 'COUNTED' END AS evidence_state
 FROM completed WHERE (company_id=? OR company_id IS NULL) AND (NOT verified OR ?::date IS NULL OR (completed_at AT TIME ZONE 'Asia/Kolkata')::date>=?::date)
 ORDER BY completed_at DESC NULLS LAST,sales_order_id DESC LIMIT 25 OFFSET ?`).all(...args,window.through,companyId,window.from,window.from,(page-1)*25):undefined;
 const blocked=summary.unscoped>0||summary.missing>0;
 const total=summary.count+summary.unscoped+summary.missing;
 return {state:summary.unscoped?'COMPANY_SCOPE_REVIEW_REQUIRED':summary.missing?'COMPLETION_EVIDENCE_REVIEW_REQUIRED':'EVALUATED',count:blocked?null:summary.count,verifiedCount:summary.count,unscopedRecords:summary.unscoped,missingCompletionEvidence:summary.missing,window,...(records?{records:records.map(row=>({...row,href:'/orders?open='+row.id})),pagination:{page,pageSize:25,total,pages:Math.ceil(total/25)}}:{})};
}
