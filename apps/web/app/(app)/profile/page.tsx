'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useApi } from '@/lib/api/provider';
import { useSession } from '@/lib/session';
import { Button, Card, CardSkeleton, ErrorState, Facts, Notice, PageHeader, TextField, fieldErrors, useToast } from '@/components/ds';
import { titleCase, formatDateTime } from '@/lib/format';
import { isPartnerRole } from '@/features/portals/navigation';

interface Profile {
  id: number; name: string; email: string; phone: string | null; role: string;
  status: string; department: string | null; onLeave: boolean | null;
  manager: string | null; backup: string | null; createdAt: string; version: string;
}

export default function ProfilePage() {
  const api = useApi(), { state, refresh, can } = useSession(), toast = useToast();
  const [profile, setProfile] = useState<Profile>();
  const [name, setName] = useState(''), [phone, setPhone] = useState('');
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(), [errors, setErrors] = useState<Record<string, string>>({});
  const accept = (value: Profile) => { setProfile(value); setName(value.name); setPhone(value.phone ?? ''); };
  const load = useCallback(async () => {
    setLoading(true); setError(undefined); setErrors({});
    try { accept(await api.data<Profile>('GET', '/api/v1/me/profile')); }
    catch (err) { setError(err); }
    finally { setLoading(false); }
  }, [api]);
  useEffect(() => { void load(); }, [load]);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!profile || busy) return;
    setBusy(true); setError(undefined); setErrors({});
    try {
      accept(await api.data<Profile>('PATCH', '/api/v1/me/profile', { name, phone: phone.trim() || null, version: profile.version }));
      await refresh();
      toast('success', 'Your profile has been saved.');
    } catch (err) { setErrors(fieldErrors(err)); setError(err); }
    finally { setBusy(false); }
  };
  const changed = Boolean(profile && (name !== profile.name || phone !== (profile.phone ?? '')));
  return <>
    <PageHeader title="My Profile" description="Your personal details and account assignments." crumbs={[{ label: 'My Profile' }]} />
    {loading ? <CardSkeleton /> : !profile ? <ErrorState error={error} onRetry={() => void load()} /> : <div className="grid-2">
      <Card title="Personal details"><form className="stack" onSubmit={save}>
        <TextField label="Full name" autoComplete="name" required maxLength={200} value={name} onChange={e => setName(e.target.value)} error={errors.name} disabled={busy} />
        <TextField label="Phone number" type="tel" autoComplete="tel" maxLength={50} value={phone} onChange={e => setPhone(e.target.value)} error={errors.phone} disabled={busy} hint="Optional. Include your country code where needed." />
        <TextField label="Login email" type="email" value={profile.email} readOnly hint="An authorized administrator manages login email changes." />
        {Boolean(error) && <ErrorState error={error} onRetry={() => void load()} />}
        <div className="cluster"><Button type="submit" busy={busy} disabled={busy || !changed || !name.trim()}>Save profile</Button><Button type="button" variant="secondary" disabled={busy || !changed} onClick={() => { accept(profile); setError(undefined); setErrors({}); }}>Cancel changes</Button></div>
      </form></Card>
      <Card title="Account assignments"><div className="stack">
        <Facts items={[
          { label: 'Role', value: titleCase(profile.role) },
          { label: 'Account status', value: titleCase(profile.status) },
          ...(!isPartnerRole(profile.role) ? [
            { label: 'Department', value: profile.department ? titleCase(profile.department) : 'Not assigned' },
            { label: 'Reporting manager', value: profile.manager ?? 'Not assigned' },
            { label: 'Backup person', value: profile.backup ?? 'Not assigned' },
            { label: 'Availability', value: profile.onLeave ? 'On leave' : 'Available' }
          ] : []),
          { label: 'Account created', value: formatDateTime(profile.createdAt) }
        ]} />
        <Notice>Roles, access, department and availability are managed by authorized administrators.</Notice>
        {!isPartnerRole(profile.role) && can('users.read') && <Link href="/users">Open Users &amp; roles</Link>}
      </div></Card>
      <Card title="Security & preferences"><div className="stack">
        {state.kind === 'ready' && <Facts items={[
          { label: 'Two-factor enrollment', value: state.mfa.enrolled ? 'Enrolled' : 'Not enrolled' },
          { label: 'Two-factor required for this session', value: state.mfa.required ? 'Yes' : 'No' }
        ]} />}
        <p>Change your password, theme and display preferences in Settings.</p>
        <Link href="/settings" className="ds-button" data-variant="secondary">Open Settings</Link>
      </div></Card>
    </div>}
  </>;
}
