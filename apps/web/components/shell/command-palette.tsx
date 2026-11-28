'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Icon, Kbd, type IconName } from '@/components/ds';
import type { ApiClient, Paginated } from '@/lib/api/client';
import { useApi } from '@/lib/api/provider';
import { useSession } from '@/lib/session';
import {useScope} from '@/lib/scope';
import { usePreferences } from '@/lib/preferences';
import { NAV } from './nav-config';

interface Hit { id: string; group: string; label: string; hint?: string; source?:'Tally'; icon: IconName; run: () => void }
interface TallyHit {id:string;kind:'customer'|'item';source:'Tally';label:string;hint:string;href:string;companyId:string;recordKey:string}

interface Searchable { group: string; permission: string; icon: IconName; path: string; label: (r: Record<string, unknown>) => string; hint: (r: Record<string, unknown>) => string; href: (r: Record<string, unknown>) => string }
const SOURCES: Searchable[] = [
  { group: 'Customers', permission: 'customers.read', icon: 'customers', path: '/api/crm/customers', label: (r) => String(r.name), hint: (r) => String(r.gstin ?? r.customer_code ?? ''), href: (r) => `/customers/${r.id}` },
  { group: 'Enquiries', permission: 'enquiries.read', icon: 'inbox', path: '/api/crm/enquiries', label: (r) => `${r.enquiry_number} · ${r.subject}`, hint: (r) => String(r.customer_name ?? ''), href: (r) => `/enquiries?open=${r.id}` },
  { group: 'Quotations', permission: 'quotations.read', icon: 'quote', path: '/api/crm/quotations', label: (r) => String(r.quotation_number ?? `Quotation ${r.id}`), hint: (r) => String(r.customer_name ?? ''), href: (r) => `/quotations/${r.id}` },
  { group: 'Items', permission: 'items.read', icon: 'items', path: '/api/crm/items', label: (r) => String(r.part_code), hint: (r) => String(r.description ?? ''), href: (r) => `/items?open=${r.id}` }
];

async function searchRecords(api: ApiClient, sources: Searchable[], term: string, signal: AbortSignal) {
  const results = await Promise.allSettled(sources.map((s) => api.get<Paginated<Record<string, unknown>>>(s.path, { query: { search: term, pageSize: 5 }, signal }).then((r) => ({ s, rows: r.data.slice(0, 5) }))));
  return results.flatMap((r) => r.status === 'fulfilled' ? r.value.rows.map((row) => ({ s: r.value.s, row })) : []);
}

/** Ctrl/Cmd+K: jump to any screen, run an action, or find a customer, enquiry, quotation or item. */
export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const api = useApi();
  const router = useRouter();
  const { can, state } = useSession();
  const {companyId}=useScope();
  const { preferences, update } = usePreferences();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [term, setTerm] = useState('');
  const [records, setRecords] = useState<Hit[]>([]);
  const [recordsKey,setRecordsKey]=useState('');
  const [active, setActive] = useState(0);
  const [searching, setSearching] = useState(false);

  const go = (href: string) => {
    onClose();
    router.push(href);
  };

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) { d.showModal(); setTerm(''); setActive(0); setTimeout(() => input.current?.focus(), 0); }
    if (!open && d.open) d.close();
  }, [open]);

  const staticHits = useMemo<Hit[]>(() => {
    const pages = NAV.flatMap((g) => g.items.filter((i) => (!i.roles || state.kind === 'ready' && i.roles.includes(state.user.role)) && (!i.ownerOnly || state.kind === 'ready' && state.user.role === 'OWNER') && (i.permission === 'authenticated' || can(i.permission))).map((i) => ({ id: `nav-${i.href}`, group: 'Go to', label: i.label, hint: i.keywords, icon: i.icon, run: () => go(i.href) })));
    const actions: Hit[] = [
      ...(can('enquiries.create') ? [{ id: 'a-enquiry', group: 'Actions', label: 'New enquiry', icon: 'plus' as IconName, run: () => go('/enquiries?new=1') }] : []),
      ...(can('quotations.create') ? [{ id: 'a-quote', group: 'Actions', label: 'New quotation', icon: 'plus' as IconName, run: () => go('/quotations/new') }] : []),
      ...(can('customers.create') ? [{ id: 'a-customer', group: 'Actions', label: 'New customer', icon: 'plus' as IconName, run: () => go('/customers?new=1') }] : []),
      ...(can('tasks.write') ? [{ id: 'a-task', group: 'Actions', label: 'New task', icon: 'plus' as IconName, run: () => go('/tasks?new=1') }] : []),
      { id: 'a-theme', group: 'Actions', label: preferences.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme', icon: preferences.theme === 'dark' ? 'sun' : 'moon', run: () => { update({ theme: preferences.theme === 'dark' ? 'light' : 'dark' }); onClose(); } }
    ];
    return [...actions, ...pages];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [can, preferences.theme]);

  useEffect(() => {
    if (!open || term.trim().length < 2) { setRecords([]);setSearching(false); return; }
    const controller = new AbortController();
    setSearching(true);setRecords([]);
    const t = setTimeout(() => {
      Promise.all([searchRecords(api, SOURCES.filter((s) => can(s.permission)), term.trim(), controller.signal),
        companyId&&(can('customers.read')||can('items.read'))?api.get<{data:TallyHit[]}>('/api/crm/search/tally',{query:{companyId,search:term.trim()},signal:controller.signal}).then(result=>result.data).catch(()=>[] as TallyHit[]):Promise.resolve([] as TallyHit[])])
        .then(([rows,tally]) => {if(controller.signal.aborted)return;setRecordsKey(`${companyId??''}:${term.trim()}`);setRecords([...rows.map(({ s, row }) => ({ id: `${s.group}-${String(row.id)}`, group: s.group, label: s.label(row), hint: s.hint(row), icon: s.icon, run: () => go(s.href(row)) })),...tally.map(row=>({id:`tally-${row.kind}-${row.companyId}-${row.recordKey}`,group:row.kind==='customer'?'Linked Tally customers':'Linked Tally items',label:row.label,hint:row.hint,source:'Tally' as const,icon:(row.kind==='customer'?'customers':'items') as IconName,run:()=>go(row.href)}))]);})
        .catch(() => {if(!controller.signal.aborted)setRecords([]);})
        .finally(() => { if (!controller.signal.aborted) setSearching(false); });
    }, 220);
    return () => { controller.abort(); clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term, open, api, can,companyId]);

  const q = term.trim().toLowerCase();
  const hits = [...staticHits.filter((h) => !q || `${h.label} ${h.hint ?? ''}`.toLowerCase().includes(q)).slice(0, q ? 8 : 12), ...(recordsKey===`${companyId??''}:${term.trim()}`?records:[])];
  useEffect(() => { setActive(0); }, [term, records.length]);
  useEffect(()=>{if(open&&hits[active])document.getElementById(`cmd-${hits[active].id}`)?.scrollIntoView({block:'nearest'});},[open,active,hits[active]?.id]);
  const groups = [...new Set(hits.map((h) => h.group))];

  return (
    <dialog ref={dialog} className="ds-dialog" aria-label="Command palette" onCancel={(e) => { e.preventDefault(); onClose(); }} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      {open && (
        <div className="ds-palette">
          <div className="ds-palette-input">
            <Icon name="search" />
            <input ref={input} role="combobox" aria-expanded="true" aria-controls={listId} aria-activedescendant={hits[active] ? `cmd-${hits[active].id}` : undefined}
              aria-label="Search screens, actions and records" placeholder="Search customers, quotes, items or type a command…" value={term} onChange={(e) => setTerm(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.max(0,Math.min(a + 1, hits.length - 1))); }
                if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
                if (e.key === 'Home') {e.preventDefault();setActive(0);}
                if (e.key === 'End') {e.preventDefault();setActive(Math.max(0,hits.length-1));}
                if (e.key === 'Enter') { e.preventDefault(); hits[active]?.run(); }
              }} />
            {searching && <span className="ds-spinner" aria-label="Searching" />}
          </div>
          <ul id={listId} role="listbox" className="ds-palette-results" aria-label="Results">
            {hits.length === 0 && <li className="ds-palette-item" aria-disabled="true"><span className="muted">{searching ? 'Searching…' : 'No matches. Try a customer name, GSTIN, part code or quotation number.'}</span></li>}
            {groups.map((g) => (
              <li key={g} role="presentation">
                <div className="ds-palette-group" role="presentation">{g}</div>
                <ul role="group" aria-label={g} style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {hits.filter((h) => h.group === g).map((h) => {
                    const index = hits.indexOf(h);
                    return (
                      <li key={h.id} id={`cmd-${h.id}`} role="option" aria-selected={index === active} className="ds-palette-item" onMouseEnter={() => setActive(index)} onClick={h.run}>
                        <Icon name={h.icon} /><span className="truncate">{h.label}</span>{h.source&&<span className="ds-badge" data-tone="neutral">Source: {h.source}</span>}{h.hint && g !== 'Go to' && <small className="truncate">{h.hint}</small>}
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
          <div className="ds-palette-foot"><span><Kbd>↑</Kbd> <Kbd>↓</Kbd> move</span><span><Kbd>Enter</Kbd> open</span><span><Kbd>Esc</Kbd> close</span></div>
        </div>
      )}
    </dialog>
  );
}
