'use client';

import { useEffect,useState } from 'react';
import Link from 'next/link';
import {ReplyDraftComposer,ReplyDraftEditor,ExcludedReplyAddresses} from '@/features/outbound/reply-drafts';
import {DocumentDraftComposer} from '@/features/outbound/document-drafts';
import {ManualAttachments} from '@/features/outbound/manual-attachments';
import {PdfActions} from '@/features/billing/pdf-actions';
import { useApi } from '@/lib/api/provider';
import { ApiError, newIdempotencyKey, type Paginated } from '@/lib/api/client';
import { useSession } from '@/lib/session';
import { formatRelative, titleCase } from '@/lib/format';
import { Button, CardSkeleton, DataTable, Drawer, EmptyState, ErrorState, Icon, Notice, PageHeader, ReasonDialog, SelectField, StatusBadge, Truncate, useAsync, useToast } from '@/components/ds';

interface Draft { id: string; status: string; workflowKey: string | null; category: string; customerId: number; customerName?: string;quotationId?:number|null;linkedRecordVersion?:number|null; recipients: string[];cc?:string[]; subject: string; body: string; approved: boolean; createdAt: string;createdBy?:number;updatedBy?:number;contentFingerprint?:string;selfApprovalAllowed?:boolean;generation?:{status:string;manualReviewRequired:boolean}|null;gateResult?:Gate[];replyContext?:{department:string;phase:string;source_href:string;source_mailbox:string;source_version:number} }
interface Gate { gate: string; passed: boolean; message: string }
interface DocumentDraft extends Draft {documentContext?:{purpose:string;department:string;source_href:string;generation_status:string}|null;attachments?:{id:string;filename:string;size:number;sha256:string}[]}
interface GateStatus { draft: Draft; passed: boolean; results: Gate[];attempts?:{id:string;status:string;attempt_number:number;provider_message_id:string|null;completed_at:string;error_detail?:{message?:string}}[] }

const GATE_LABEL: Record<string, string> = {
  VERIFIED_RECORD: 'Verified CRM record', REGISTERED_EMAIL: 'Registered customer email', MANUAL_RESPONSE_LIST: 'Not on the manual-reply list',
  WORKFLOW_SWITCH: 'Workflow switch ON', CUSTOMER_CHECKLIST: 'Customer ticked for this message type', DRAFT_APPROVED: 'Text approved by an employee', NOT_BANK: 'Not a bank address',SOURCE_REVIEW:'Original request verification',EMAIL_PROVIDER:'Sending account'
};

/** Draft-first outbound email: sent only when every gate passes. */
export default function MessagesPage() {
  const api = useApi();
  const { can,state:session } = useSession();
  const toast = useToast();
  const [status, setStatus] = useState('DRAFT');
  const [page, setPage] = useState(1);
  const [list, reload] = useAsync((signal) => api.get<Paginated<Draft>>('/api/v1/messages/drafts', { query: { status, page }, signal }), [status, page]);
  const [open, setOpen] = useState<Draft | null>(null);
  const [gates, reloadGates] = useAsync(() => open ? api.data<GateStatus>('GET', `/api/v1/messages/drafts/${open.id}`) : Promise.resolve(null), [open?.id]);
  const [act, setAct] = useState<'approve' | 'reject' | 'refresh-source' | 'checklist' | null>(null);
  const [editing,setEditing]=useState(false);
  const [sendKey, setSendKey] = useState(newIdempotencyKey);
  const [sending, setSending] = useState(false);
  const data = list.status === 'ready' ? list.data : list.data;
  const current:DocumentDraft|null=gates.status==='ready'&&gates.data?gates.data.draft:open;
  const openDraft=(id:string)=>{void api.data<GateStatus>('GET',`/api/v1/messages/drafts/${id}`).then(g=>{setOpen(g.draft);setStatus(g.draft.status);reload();reloadGates();}).catch(e=>toast('danger',e instanceof Error?e.message:'Could not open draft.'));};
  useEffect(()=>{const id=new URLSearchParams(window.location.search).get('draftId');if(id)openDraft(id);},[]);

  const send = async () => {
    if (!open) return;
    setSending(true);
    try {
      const sent=await api.data<{status:string;businessUpdate?:{status:string;message?:string}}>('POST', '/api/v1/messages/send', { draftId: open.id,expectedFingerprint:current?.contentFingerprint }, { idempotencyKey: sendKey });
      if(sent.status!=='SENT')throw new Error('Sending has not been confirmed. Review delivery history before retrying.');
      toast(sent.businessUpdate?.status==='REVIEW_REQUIRED'?'info':'success',sent.businessUpdate?.message||'Email sent.'); setOpen(null); setSendKey(newIdempotencyKey()); reload();
    } catch (e) {
      toast('danger', e instanceof Error ? e.message : 'Not sent.');
      if (e instanceof ApiError && ['GATE_BLOCKED','PROVIDER_REJECTED','PROVIDER_NOT_CONFIGURED','SENDER_NOT_CONFIGURED'].includes(e.code)) setSendKey(newIdempotencyKey());
      reloadGates();
    } finally { setSending(false); }
  };
  const results = current?.status==='SENT'&&current.gateResult?.length?current.gateResult:gates.status === 'ready' ? gates.data?.results ?? [] : [];

  return (
    <>
      <PageHeader title="Outbound drafts" crumbs={[{ label: 'Sales' }, { label: 'Outbound drafts' }]}
        description="Review messages and their exact PDF attachments here. Authorised staff approve and send; source, recipient and approval checks must pass. Automation switches remain separate." />
      {can('outbound.read')&&<DocumentDraftComposer onCreated={openDraft}/>}
      {can('outbound.read')&&<ReplyDraftComposer onCreated={id=>{void api.data<GateStatus>('GET',`/api/v1/messages/drafts/${id}`).then(g=>{setOpen(g.draft);reload();}).catch(e=>toast('danger',e instanceof Error?e.message:'Could not open draft.'));}}/>}
      <DataTable<Draft> id="drafts" caption="Outbound drafts" rows={data?.data} rowKey={(d) => d.id} onRowClick={setOpen} loading={list.status === 'loading'} error={list.status === 'error' ? list.error : undefined} onRetry={reload}
        pagination={data?.pagination} onPage={setPage}
        filters={<SelectField label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} placeholder="All" options={['DRAFT', 'APPROVED', 'SENDING', 'SENT', 'REJECTED'].map((v) => ({ value: v, label: titleCase(v) }))} />}
        empty={<EmptyState title={status === 'DRAFT' ? 'No drafts waiting' : 'No drafts match'} illustration="done">Drafts appear when an approved workflow prepares a message.</EmptyState>}
        columns={[
          { key: 'subject', header: 'Subject', render: (d) => <div style={{ minWidth: 0 }}><Truncate className="ds-cell-primary" text={d.subject} /><span className="ds-cell-secondary">{titleCase(d.category)}</span></div> },
          { key: 'customer', header: 'Customer', render: (d) => <Truncate text={d.customerName ?? `#${d.customerId}`} /> },
          { key: 'to', header: 'To', render: (d) => <Truncate text={d.recipients.join(', ')} /> },
          { key: 'status', header: 'Status', render: (d) => <StatusBadge status={d.status} /> },
          { key: 'created', header: 'Created', render: (d) => <span className="ds-cell-secondary">{formatRelative(d.createdAt)}</span> }
        ]} />
      <Drawer open={Boolean(open)} title={current?.subject ?? ''} description={current ? `To ${current.recipients.join(', ')}` : undefined} onClose={() => setOpen(null)}
        footer={current && !['SENT', 'REJECTED', 'SENDING'].includes(current.status) ? <>
          <Button variant="secondary" onClick={()=>setEditing(true)}>Edit reply</Button>
          {can('outbound.approve')&&<>
          <Button variant="secondary" onClick={() => setAct('reject')}>Reject</Button>
          {!current?.approved && <Button variant="secondary" icon="check" disabled={!current?.selfApprovalAllowed&&session.kind==='ready'&&[current?.updatedBy,current?.createdBy].includes(session.user.id)} onClick={() => setAct('approve')}>Approve text</Button>}
          <Button icon="mail" busy={sending} disabled={gates.status !== 'ready' || !gates.data?.passed} onClick={() => void send()}>Send</Button>
          </>}
        </> : undefined}>
        {open && <div className="stack-lg">
          {current?.generation&&<Notice tone={current.generation.status==='RAW_FALLBACK'?'warning':'info'} title={current.generation.status==='RAW_FALLBACK'?'Raw reply saved ? manual review needed':current.generation.status==='CLARIFICATION_TEMPLATE'?'Missing-information template':'OpenAI-formatted draft'}>{current.generation.status==='RAW_FALLBACK'?'Rewriting was unavailable or could not preserve the details. Your original text has been saved. Review and edit it before approval.':'Check that the wording still matches your intended meaning, names, numbers and commitments before approval.'}</Notice>}
          {current?.replyContext&&<div className="ds-card ds-card-pad stack-sm"><strong>{titleCase(current.replyContext.department)} · {titleCase(current.replyContext.phase)}</strong><span>Reply from: {current.replyContext.source_mailbox}</span><span>Request revision: {current.replyContext.source_version}</span>{current.replyContext.phase==='RESPONSE'&&current.quotationId&&<span>Quotation {can('quotations.read')?<Link href={'/quotations/'+current.quotationId}>#{current.quotationId}</Link>:'#'+current.quotationId} ? Version: {current.linkedRecordVersion??'Needs verified quotation review'}</span>}<Link href={current.replyContext.source_href}>Open original request</Link>{!['SENT','REJECTED','SENDING'].includes(current.status)&&<Button variant="secondary" onClick={()=>setAct('refresh-source')}>Refresh source checks</Button>}</div>}
          {current?.documentContext&&<section className="ds-card ds-card-pad stack-sm"><strong>{titleCase(current.documentContext.purpose)}</strong><p>Department: {titleCase(current.documentContext.department)}. This draft includes the saved PDF package.</p><Link href={current.documentContext.source_href}>Open business record</Link></section>}
          {current&&current.replyContext?.phase!=='ACKNOWLEDGEMENT'&&['DRAFT','APPROVED'].includes(current.status)&&<ManualAttachments key={current.id} draftId={current.id} expectedFingerprint={current.contentFingerprint} onSaved={()=>{reloadGates();reload();toast('success','PDF saved. Review all attachments and approve again before sending.');}}/>}
          <div className="ds-card ds-card-pad" style={{ whiteSpace: 'pre-wrap',overflowWrap:'anywhere', background: 'var(--color-surface-sunken)' }}>{current?.body}</div>
          {Boolean(current?.attachments?.length)&&<section className="stack-sm"><h3>PDF attachments — review before sending</h3>{current!.attachments!.map(file=><div className="ds-card ds-card-pad stack-sm" key={file.id}><strong>{file.filename}</strong><span className="muted">{Math.ceil(file.size/1024)} KB · Exact saved attachment</span><PdfActions path={`/api/v1/messages/drafts/${current!.id}/attachments/${file.id}/pdf`} body={{}} filename={file.filename}/></div>)}</section>}
          {current&&!current.documentContext&&current.category!=='missing_information'&&current.replyContext?.phase!=='ACKNOWLEDGEMENT'&&!['SENT','REJECTED','SENDING'].includes(current.status)&&<DocumentDraftComposer draftId={current.id} expectedFingerprint={current.contentFingerprint} onCreated={openDraft}/>}
          {!current?.selfApprovalAllowed&&session.kind==='ready'&&[current?.updatedBy,current?.createdBy].includes(session.user.id)&&<p className="muted">A different authorised employee must approve text you created or edited.</p>}
          <div className="stack-sm"><h3>{current?.status==='SENT'?'Checks recorded when sent':'Send checks'}</h3>
            {gates.status === 'loading' && <CardSkeleton />}
            {gates.status === 'error' && <ErrorState error={gates.error} onRetry={reloadGates} />}
            {gates.status === 'ready' && <>
              <p role="status">{results.filter(g=>g.passed).length} of {results.length} send checks passed.</p>
              <ul className="stack-sm" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                {results.map((g) => <li key={g.gate} className="cluster" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}><StatusBadge status={g.passed ? 'APPROVED' : 'BLOCKED'} label={g.passed ? 'Pass' : 'Blocked'} /><span><strong>{GATE_LABEL[g.gate] ?? titleCase(g.gate)}</strong><br /><span className="ds-cell-secondary">{g.message}</span></span></li>)}
              </ul>
              {current?.status!=='SENT'&&!gates.data?.passed && <p className="ds-cell-secondary"><Icon name="info" style={{ display: 'inline', width: 'var(--icon-sm)', height: 'var(--icon-sm)', verticalAlign: 'text-bottom' }} /> Send stays disabled until every check passes.</p>}
              {current?.status!=='SENT'&&can('outbound.checklist.manage')&&open.customerId&&<Button variant="secondary" onClick={()=>setAct('checklist')}>Enable customer for this message type</Button>}
            </>}
          </div>
          {gates.status==='ready'&&Boolean(gates.data?.attempts?.length)&&<div className="stack-sm"><h3>Delivery history</h3>{gates.data!.attempts!.map(a=><div key={a.id} className="ds-card ds-card-pad"><strong>Attempt {a.attempt_number} · {titleCase(a.status)}</strong><p>{a.provider_message_id?`Provider receipt: ${a.provider_message_id}`:a.error_detail?.message||'No delivery receipt recorded.'}</p></div>)}</div>}
        </div>}
      </Drawer>
      <ReplyDraftEditor draft={editing?current:null} onClose={()=>setEditing(false)} onSaved={()=>{setSendKey(newIdempotencyKey());reload();reloadGates();}}/>
      <ReasonDialog open={act !== null} title={act === 'approve' ? 'Approve this text' : act==='refresh-source'?'Refresh source checks':act==='checklist'?'Enable customer message type':'Reject draft'} danger={act === 'reject'} confirmLabel={act === 'approve' ? 'Approve' : act==='reject'?'Reject':'Confirm'} onClose={() => setAct(null)}
        onConfirm={async (reason) => {
          if (!open) return;
          if(act==='checklist'){await api.data('PUT',`/api/v1/customers/${open.customerId}/message-checklist/${open.category}`,{ticked:true,reason});toast('success','Customer checklist updated.');}
          else if(act==='refresh-source'){await api.data('POST',`/api/v1/messages/drafts/${open.id}/refresh-source`,{reason});toast('success','Source checks refreshed; text needs approval again.');}
          else {const updated = await api.data<Draft>('POST', `/api/v1/messages/drafts/${open.id}/${act}`, { reason, ...(act==='approve'?{expectedFingerprint:current?.contentFingerprint}:{}) });setOpen(act==='reject'?null:{...open,...updated});toast('success',act==='approve'?'Draft approved.':'Draft rejected.');}
          setSendKey(newIdempotencyKey());reload();reloadGates();
        }} />
      {session.kind==='ready'&&session.user.role==='OWNER'&&can('outbound.checklist.manage')&&<ExcludedReplyAddresses/>}
    </>
  );
}
