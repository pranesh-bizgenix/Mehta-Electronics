import assert from 'node:assert/strict';
import { getConfig } from '../src/config.js';
import { createDatabase } from '../src/postgres.js';
import { ProfileRepository } from '../src/modules/admin/profile-service.js';

// Two existing-database sessions, SELECT locks only, always rolled back.
// No user, session, contact, permission or schema is modified.
if (process.env.VERIFY_AUTHORIZED_RDS_ROLLBACK !== 'true') throw Error('Explicit lock-verification opt-in required.');
const config = getConfig(), target = new URL(config.databaseUrl);
if (target.hostname !== 'mehta-controldesk-db01.chs2eymsy2ec.ap-southeast-2.rds.amazonaws.com' || target.pathname !== '/postgres' || target.searchParams.get('sslmode') !== 'require') throw Error('Unexpected verification target.');
const first = createDatabase(config), second = createDatabase(config);
try {
  await first.withConnection(() => second.withConnection(async () => {
    const row = await first.prepare("SELECT id FROM users WHERE name='TEST_EXECUTIVE' AND email LIKE '%@test.local' AND role='EXECUTIVE' AND status='ACTIVE'").get();
    assert.ok(row, 'Existing labelled test Executive required; no account is created.');
    const repository = new ProfileRepository(second);
    try {
      await first.exec('BEGIN'); await second.exec('BEGIN');
      await first.prepare('SELECT id FROM users WHERE id=? FOR KEY SHARE').get(row.id);
      assert.equal((await repository.get(row.id, true)).id, row.id);
      console.log('PASS contact edit lock is compatible with existing foreign-key references');
    } finally { await second.exec('ROLLBACK'); await first.exec('ROLLBACK'); }
    try {
      await first.exec('BEGIN'); await second.exec('BEGIN');
      await first.prepare('SELECT id FROM users WHERE id=? FOR UPDATE').get(row.id);
      const started = performance.now();
      await assert.rejects(repository.get(row.id, true), { status: 409, code: 'PROFILE_UPDATE_BUSY' });
      assert.ok(performance.now() - started < 5000, 'Busy save must fail promptly.');
      console.log('PASS conflicting account update returns a prompt 409 without waiting or overwriting');
    } finally { await second.exec('ROLLBACK'); await first.exec('ROLLBACK'); }
  }));
} finally { await second.close(); await first.close(); }
