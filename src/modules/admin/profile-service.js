import { s, validate } from '../../core/schema.js';
import { conflict, forbidden } from '../../core/errors.js';
import { isPortalRole } from '../../portal-policy.js';

export const profileBody = s.object({
  name: s.string({ min: 1, max: 200 }),
  phone: s.string({ max: 50, pattern: /^[+\d\s().#xX-]*$/ }).nullable(),
  version: s.string({ min: 1, max: 100 })
});

/** Uses the existing users row. The target always comes from the session. */
export class ProfileRepository {
  constructor(db) { this.db = db; }
  async get(id, lock = false) {
    try { return await this.db.prepare(`SELECT id,name,email,phone,role,status,department,on_leave,
      manager_user_id,backup_user_id,created_at,updated_at::text AS version
      FROM users WHERE id=?${lock ? ' FOR NO KEY UPDATE NOWAIT' : ''}`).get(id); }
    catch (error) {
      if (lock && error.code === '55P03') throw conflict('Your account is being updated. Please try saving again shortly.', 'PROFILE_UPDATE_BUSY');
      throw error;
    }
  }
  async personName(id) { return id == null ? null : (await this.db.prepare('SELECT name FROM users WHERE id=?').get(id))?.name ?? null; }
  async update(id, body) {
    await this.db.prepare('UPDATE users SET name=?,phone=?,updated_at=clock_timestamp() WHERE id=?').run(body.name, body.phone, id);
  }
}

export class ProfileService {
  constructor({ repository, transactions, audit }) { Object.assign(this, { repository, transactions, audit }); }
  async view(row) {
    if (!row || row.status !== 'ACTIVE') throw forbidden('Your account is not active.');
    const partner = isPortalRole(row.role);
    return {
      id: row.id, name: row.name, email: row.email, phone: row.phone, role: row.role,
      status: row.status, department: partner ? null : row.department,
      onLeave: partner ? null : row.on_leave,
      manager: partner ? null : await this.repository.personName(row.manager_user_id),
      backup: partner ? null : await this.repository.personName(row.backup_user_id),
      createdAt: row.created_at, version: row.version
    };
  }
  async get(actor) { return this.view(await this.repository.get(actor.id)); }
  async update(actor, input) {
    const body = validate(profileBody, input);
    return this.transactions.run(actor, 'User updated their own profile', async () => {
      const old = await this.repository.get(actor.id, true);
      if (!old || old.status !== 'ACTIVE') throw forbidden('Your account is not active.');
      if (old.version !== body.version) throw conflict('Your account changed. Reload the profile before saving again.');
      if (old.name === body.name && (old.phone ?? null) === body.phone) return this.view(old);
      await this.repository.update(actor.id, body);
      const next = await this.repository.get(actor.id);
      await this.audit.record({ actorId: actor.id, entity: 'USER', recordId: actor.id,
        action: 'UPDATE_PROFILE', oldValue: { name: old.name, phone: old.phone },
        newValue: { name: next.name, phone: next.phone }, reason: 'User updated their own profile' });
      return this.view(next);
    });
  }
}

export class ProfileController {
  constructor(profile) { this.profile = profile; }
  routes() {
    return [
      { method: 'GET', path: '/api/v1/me/profile', permission: 'authenticated', handler: async ({ user }) => ({ data: await this.profile.get(user) }) },
      { method: 'PATCH', path: '/api/v1/me/profile', permission: 'authenticated', body: profileBody, handler: async ({ user, body }) => ({ data: await this.profile.update(user, body) }) }
    ];
  }
}
