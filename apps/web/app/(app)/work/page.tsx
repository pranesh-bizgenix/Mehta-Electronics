'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useApi } from '@/lib/api/provider';
import { useSession } from '@/lib/session';
import type { Paginated } from '@/lib/api/client';
import { formatDateTime, titleCase } from '@/lib/format';
import { Button, Checkbox, DataTable, EmptyState, ErrorState, Notice, PageHeader, ReasonDialog, SelectField, SlaChip, StatusBadge, Truncate, useAsync, useToast } from '@/components/ds';

interface WorkRow {
  id: string; entityType: string; entityId: string; title: string; department: string | null; status: string; owner: string | null; backup: string | null;
  ownerId: number | null; backupId: number | null; dueAt: string | null; slaState: string; escalationLevel: number; escalatedToMe: boolean; overdue: boolean;
}

/** My work: everything I own or that escalated to me, earliest due first. */
export default function MyWorkPage() {
  const api = useApi();
  const { can } = useSession();
  const toast = useToast();
  const [selected, setSelected] = useState<WorkRow | null>(null);
  const [owner, setOwner] = useState('');
  const [backup, setBackup] = useState('');
  const [applySla, setApplySla] = useState(false);
  const [people, reloadPeople] = useAsync(signal => selected && can('work.reassign') ? api.data<{id:number;name:string;status?:string}[]>('GET','/api/v1/work-items/assignees',undefined,{signal}) : Promise.resolve([]), [selected?.id]);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [state, reload] = useAsync((signal) => api.get<Paginated<WorkRow>>('/api/v1/me/work', { query: { page, pageSize: 25, status }, signal }), [page, status]);
  const data = state.status === 'ready' ? state.data : state.data;
  const incomplete = data?.data.filter(row => ['OPEN','IN_PROGRESS','WAITING'].includes(row.status) && (!row.backup || !row.dueAt)) ?? [];
  const peopleOptions = (people.data ?? []).filter(person => person.status === undefined || person.status === 'ACTIVE').map(person => ({value:String(person.id),label:person.name}));

  return (
    <>
      <PageHeader title="My work" crumbs={[{ label: 'Overview', href: '/dashboard' }, { label: 'My work' }]}
        description="Records you own or that were escalated to you. The SLA clock follows the owner’s business-hours policy." />
      {incomplete.length > 0 && <Notice tone="warning" title={`${incomplete.length} records on this page need coverage setup`}>
        Set a different active backup and apply the configured response-time policy. Missing values are not treated as complete coverage.
        {can('rules.read') ? <p><Link href="/rules">Open Rules to configure response times</Link>. Applying a policy uses the record's original start time; it does not restart its clock.</p> : <p>Ask an authorised manager to configure response times and record coverage.</p>}
      </Notice>}
      <DataTable<WorkRow> id="my-work" caption="My work" rows={data?.data} loading={state.status === 'loading'} error={state.status === 'error' ? state.error : undefined} onRetry={reload}
        rowKey={(r) => r.id} pagination={data?.pagination} onPage={setPage}
        filters={<SelectField label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} placeholder="All open" options={['OPEN', 'IN_PROGRESS', 'WAITING', 'DONE', 'CANCELLED'].map((v) => ({ value: v, label: titleCase(v) }))} />}
        empty={<EmptyState title="Nothing assigned to you" illustration="done">New enquiries, quotations, orders and tasks appear here when you own them.</EmptyState>}
        columns={[
          { key: 'title', header: 'Record', render: (r) => <div style={{ minWidth: 0 }}>{r.entityType==='PORTAL_COMPLAINT'?<Link href={`/support/portal-requests?requestId=${encodeURIComponent(r.entityId)}`}>{r.title}</Link>:r.entityType==='PORTAL_RFQ_REPLY'?<Link href={`/purchasing/portal-replies?requestId=${encodeURIComponent(r.entityId)}`}>{r.title}</Link>:r.entityType==='SALES_INTAKE'?<Link href={`/incoming-requests?requestId=${encodeURIComponent(r.entityId)}`}>{r.title}</Link>:<Truncate className="ds-cell-primary" text={r.title} />}<span className="ds-cell-secondary">{titleCase(r.entityType)}{r.department ? ` · ${titleCase(r.department)}` : ''}</span></div> },
          { key: 'status', header: 'Status', render: (r) => <StatusBadge status={r.status} /> },
          { key: 'sla', header: 'SLA', render: (r) => <SlaChip dueAt={r.dueAt} state={r.slaState} /> },
          { key: 'due', header: 'Due', render: (r) => <span className="num">{formatDateTime(r.dueAt)}</span>, optional: true },
          { key: 'owner', header: 'Owner / backup', render: (r) => <><span>{r.owner ?? '—'}</span><br /><span className="ds-cell-secondary">{r.backup ?? 'No backup'}</span></> },
          { key: 'esc', header: 'Escalation', render: (r) => r.escalatedToMe ? <StatusBadge status="WAITING" label={r.escalationLevel === 2 ? 'Escalated to you · manager' : 'Escalated to you · backup'} /> : r.escalationLevel ? `Level ${r.escalationLevel}` : <span className="subtle">—</span> },
          ...(can('work.reassign') ? [{ key: 'coverage', header: 'Coverage', render: (r: WorkRow) => ['OPEN','IN_PROGRESS','WAITING'].includes(r.status) ? <Button variant="secondary" size="sm" onClick={() => {setSelected(r);setOwner(r.ownerId ? String(r.ownerId) : '');setBackup(r.backupId ? String(r.backupId) : '');setApplySla(false);}}>Set coverage</Button> : <span>Closed record</span> }] : [])
        ]} />
      <ReasonDialog open={Boolean(selected)} title="Set work coverage" confirmLabel="Save coverage" confirmDisabled={people.status !== 'ready' || !owner || !backup || owner === backup} onClose={() => setSelected(null)} onConfirm={async reason => {
        if (!selected) return;
        await api.data('POST', `/api/v1/work-items/${selected.id}/reassign`, {ownerUserId:Number(owner),backupUserId:Number(backup),applySlaPolicy:applySla,reason});
        reload();toast('success','Work coverage saved with its audit history.');
      }}>
        <p>{selected?.title}</p>
        {people.status === 'error' && <ErrorState error={people.error} onRetry={reloadPeople}/>}
        <SelectField label="Owner" required value={owner} placeholder="Choose active owner" options={peopleOptions} onChange={event => {setOwner(event.target.value);if(event.target.value===backup)setBackup('');}}/>
        <SelectField label="Backup person" required value={backup} placeholder="Choose a different active person" options={peopleOptions.filter(person => person.value!==owner)} onChange={event => setBackup(event.target.value)}/>
        {!selected?.dueAt && <Checkbox label="Apply the configured response-time policy from the original start time" checked={applySla} onChange={event => setApplySla(event.target.checked)}/>}
        <p>{selected?.dueAt ? 'The existing deadline is preserved.' : 'Without an approved policy the deadline remains unset. Configure Rules first, then select the policy option here.'} No outgoing reminder is enabled by this action.</p>
      </ReasonDialog>
    </>
  );
}
