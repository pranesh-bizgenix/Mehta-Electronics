import test from 'node:test';
import assert from 'node:assert/strict';
import { ProfileController, ProfileRepository, ProfileService } from '../src/modules/admin/profile-service.js';
import { portalPathAllowed } from '../src/portal-policy.js';
import { TransactionRunner } from '../src/core/runtime.js';

const base = () => ({ id: 42, name: 'Staff Person', email: 'staff@example.test', phone: null,
  role: 'EXECUTIVE', status: 'ACTIVE', department: 'SALES', on_leave: false,
  manager_user_id: 8, backup_user_id: 9, created_at: '2026-01-01T00:00:00Z', version: 'version-1',
  password_hash: 'PRIVATE', csrf_token: 'PRIVATE' });
function fixture(row = base()) {
  const calls = [], audits = [];
  const repository = {
    get: async (id, lock) => { calls.push(['get', id, lock]); assert.equal(id, 42); return row; },
    personName: async id => { calls.push(['person', id]); return id === 8 ? 'Manager' : 'Backup'; },
    update: async (id, body) => { calls.push(['update', id]); row = { ...row, name: body.name, phone: body.phone, version: 'version-2' }; }
  };
  const service = new ProfileService({ repository, transactions: { run: async (actor, reason, fn) => fn() }, audit: { record: async entry => audits.push(entry) } });
  return { service, calls, audits, repository };
}
const actor = { id: 42, role: 'EXECUTIVE' };
const change = { name: 'Updated Person', phone: '+91 (123) 456-7890', version: 'version-1' };

test('All roles, including future staff roles and partners, read their own profile without users.read', async () => {
  for (const role of ['OWNER', 'ADMIN', 'MANAGER', 'EXECUTIVE', 'ACCOUNTS', 'SALES_EXECUTIVE', 'SUPPORT_COORDINATOR', 'LOGISTICS_LEAD', 'STORE_STAFF', 'CUSTOMER_PORTAL', 'VENDOR_PORTAL', 'FUTURE_STAFF_ROLE']) {
    const { service, calls } = fixture({ ...base(), role });
    const value = await service.get({ id: 42, role });
    assert.equal(value.id, 42); assert.equal(value.role, role);
    assert.equal(value.password_hash, undefined); assert.equal(value.csrf_token, undefined);
    assert.equal(calls[0][1], 42);
  }
});
test('Self-edit locks the session user, updates only contact fields and audits within the transaction', async () => {
  const { service, calls, audits } = fixture();
  const result = await service.update(actor, change);
  assert.equal(result.name, change.name); assert.equal(result.phone, change.phone);
  assert.equal(result.role, 'EXECUTIVE'); assert.equal(result.email, 'staff@example.test');
  assert.deepEqual(calls[0], ['get', 42, true]);
  assert.equal(audits.length, 1); assert.equal(audits[0].actorId, 42); assert.equal(audits[0].recordId, 42);
  assert.equal(audits[0].action, 'UPDATE_PROFILE');
  assert.deepEqual(audits[0].newValue, { name: change.name, phone: change.phone });
});
test('Partners can edit their own contacts without revealing staff assignments', async () => {
  for (const role of ['CUSTOMER_PORTAL', 'VENDOR_PORTAL']) {
    const { service, calls } = fixture({ ...base(), role });
    const result = await service.update({ id: 42, role }, change);
    assert.equal(result.department, null); assert.equal(result.manager, null); assert.equal(result.backup, null);
    assert.equal(calls.some(call => call[0] === 'person'), false);
  }
});
test('Cannot target another user or modify access, login email or arbitrary fields', async () => {
  for (const key of ['id', 'userId', 'email', 'role', 'status', 'department', 'onLeave', 'managerUserId', 'backupUserId', 'password', '__proto__', 'constructor', 'toString']) {
    const { service, calls } = fixture();
    const input = JSON.parse(JSON.stringify(change));
    Object.defineProperty(input, key, { value: 'OWNER', enumerable: true });
    await assert.rejects(service.update(actor, input), { status: 422 });
    assert.equal(calls.length, 0);
  }
});
test('Invalid contact fields and missing version cannot mutate data', async () => {
  for (const patch of [{ name: '   ' }, { name: 'a'.repeat(201) }, { phone: 'not a phone' }, { phone: '1'.repeat(51) }, { version: undefined }]) {
    const { service, calls } = fixture();
    await assert.rejects(service.update(actor, { ...change, ...patch }), { status: 422 });
    assert.equal(calls.length, 0);
  }
});
test('Empty phone removes the optional number and names are normalized', async () => {
  const { service } = fixture();
  const result = await service.update(actor, { ...change, name: '  New   Name  ', phone: '' });
  assert.equal(result.name, 'New Name'); assert.equal(result.phone, null);
});
test('A stale save, including a repeated request, cannot overwrite a later edit', async () => {
  const { service, audits } = fixture();
  await service.update(actor, change);
  await assert.rejects(service.update(actor, { ...change, name: 'Stale overwrite' }), { status: 409 });
  assert.equal(audits.length, 1);
});
test('A no-op save does not write or add duplicate audit entries', async () => {
  const { service, calls, audits } = fixture();
  await service.update(actor, { name: base().name, phone: null, version: 'version-1' });
  assert.equal(calls.some(call => call[0] === 'update'), false); assert.equal(audits.length, 0);
});
test('Inactive, locked and missing accounts fail closed even with an old active session', async () => {
  for (const row of [{ ...base(), status: 'INACTIVE' }, { ...base(), status: 'LOCKED' }, null]) {
    const { service, calls } = fixture(row);
    await assert.rejects(service.get(actor), { status: 403 });
    await assert.rejects(service.update(actor, change), { status: 403 });
    assert.equal(calls.some(call => call[0] === 'update'), false);
  }
});
test('Audit failure propagates and the shared transaction rolls back', async () => {
  const { service } = fixture();
  const statements = [];
  service.transactions = new TransactionRunner({ withConnection: fn => fn(), exec: async sql => statements.push(sql), prepare: () => ({ get: async () => ({}) }) });
  service.audit = { record: async () => { throw new Error('audit unavailable'); } };
  await assert.rejects(service.update(actor, change), /audit unavailable/);
  assert.deepEqual(statements, ['BEGIN', 'ROLLBACK']);
});
test('Controller stays session-only with no target ID, MFA exemption or new permission keys', () => {
  for (const route of new ProfileController({}).routes()) {
    assert.equal(route.path, '/api/v1/me/profile'); assert.equal(route.permission, 'authenticated');
    assert.equal(Boolean(route.mfaExempt), false);
  }
  for (const role of ['CUSTOMER_PORTAL', 'VENDOR_PORTAL']) {
    assert.equal(portalPathAllowed(role, 'GET', '/api/v1/me/profile'), true);
    assert.equal(portalPathAllowed(role, 'PATCH', '/api/v1/me/profile'), true);
    assert.equal(portalPathAllowed(role, 'PATCH', '/api/v1/me/profile/43'), false);
    assert.equal(portalPathAllowed(role, 'PATCH', '/api/v1/users/43'), false);
  }
});
test('Repository writes existing contact columns only, scoped to the current ID', async () => {
  const queries = [];
  const repository = new ProfileRepository({ prepare: sql => ({ run: async (...args) => queries.push({ sql, args }) }) });
  await repository.update(42, change);
  assert.match(queries[0].sql, /^UPDATE users SET name=\?,phone=\?,updated_at=clock_timestamp\(\) WHERE id=\?$/);
  assert.deepEqual(queries[0].args, [change.name, change.phone, 42]);
});

test('A contended profile save fails promptly and rolls back without changing contacts or auditing', async () => {
  const statements = [], queries = [];
  const busy = Object.assign(new Error('database detail must not be exposed'), { code: '55P03' });
  const repository = new ProfileRepository({ prepare: sql => ({ get: async () => { queries.push(sql); throw busy; } }) });
  const service = new ProfileService({ repository,
    transactions: new TransactionRunner({ withConnection: fn => fn(), exec: async sql => statements.push(sql), prepare: () => ({ get: async () => ({}) }) }),
    audit: { record: async () => assert.fail('A rejected save must not audit a change') } });
  await assert.rejects(service.update(actor, change), { status: 409, code: 'PROFILE_UPDATE_BUSY' });
  assert.match(queries[0], /WHERE id=\? FOR NO KEY UPDATE NOWAIT$/);
  assert.deepEqual(statements, ['BEGIN', 'ROLLBACK']);
  await assert.rejects(repository.get(actor.id), error => error === busy);
});
