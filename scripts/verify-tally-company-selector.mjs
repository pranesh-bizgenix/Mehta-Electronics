import assert from 'node:assert/strict';
import { getConfig } from '../src/config.js';
import { connectPostgres } from '../src/postgres.js';
import { storedTallyRoutes } from '../src/tally-read-routes.js';

// Inspect the actual route SQL against the existing database, read-only.
const sql = connectPostgres(getConfig().databaseUrl, { postgresOptions: { max: 1, connect_timeout: 10 } });
try {
  await sql.begin('isolation level repeatable read read only', async tx => {
    await tx`SET LOCAL statement_timeout='10s'`;
    let statement, response;
    const routes = storedTallyRoutes({
      db: { prepare: text => ({ all: () => { statement = text; return tx.unsafe(text); } }) },
      config: {}, route: (method, pattern, permission, handler) => ({ pattern, handler }),
      json: (_res, status, body) => { assert.equal(status, 200); response = body; }
    });
    const started = performance.now();
    await routes.find(r => r.pattern === '/api/tally/read-companies').handler({ user: { role: 'OWNER' } });
    const elapsedMs = Math.round(performance.now() - started), first = response;
    await routes.find(r => r.pattern === '/tally/read-companies').handler({ user: { role: 'OWNER' } });
    assert.deepEqual(response, first);
    assert.equal(new Set(first.data.map(c => c.id)).size, first.data.length);
    assert.ok(first.data.every(c => typeof c.has_active_import === 'boolean' && typeof c.display_name === 'string'));
    const plan = (await tx.unsafe('EXPLAIN (ANALYZE, FORMAT JSON) ' + statement))[0]['QUERY PLAN'][0];
    const walk = node => [node, ...(node.Plans || []).flatMap(walk)];
    const cache = walk(plan.Plan).filter(n => n['Relation Name'] === 'tally_visibility_current_cache');
    assert.ok(cache.length && cache.every(n => ['Index Scan', 'Index Only Scan'].includes(n['Node Type'])));
    assert.ok(cache.every(n => n['Actual Rows'] <= 1));
    console.log(JSON.stringify({ passed: true, mode: 'READ_ONLY', aliasesEqual: true,
      companies: first.data.length, active: first.data.filter(c => c.has_active_import).length,
      elapsedMs, cachePlan: cache.map(n => n['Node Type']), serverExecutionMs: plan['Execution Time'],
      migrationRequired: false }));
  });
} finally { await sql.end({ timeout: 2 }); }
