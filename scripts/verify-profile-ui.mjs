// Browser verification against the existing combined server with intercepted API
// fixtures. No credentials, database access or business writes are performed.
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';
import { createControlDeskServer } from '../src/controldesk-server.js';

const webDirectory = path.resolve(process.argv[2] || 'apps/web');
const app = await createControlDeskServer({ webDirectory, port: 3000,
  api: (_req, res) => { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"error":"Fixture interception required"}'); }
});
await new Promise((resolve, reject) => { app.server.once('error', reject); app.server.listen(3000, '127.0.0.1', resolve); });
let browser;
const results = [];
try {
  browser = await chromium.launch({ headless: true });
  const roles = ['OWNER', 'ADMIN', 'MANAGER', 'EXECUTIVE', 'ACCOUNTS', 'SALES_EXECUTIVE', 'SUPPORT_COORDINATOR', 'LOGISTICS_LEAD', 'STORE_STAFF', 'CUSTOMER_PORTAL', 'VENDOR_PORTAL', 'FUTURE_STAFF_ROLE'];
  for (const width of [1440, 390]) for (const role of roles) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    try {
      const page = await context.newPage(), exceptions = [];
      page.on('pageerror', error => exceptions.push(error.message));
      let profile = { id: 42, name: 'Profile Example', email: 'profile@example.test', phone: null,
        role, status: 'ACTIVE', department: role.endsWith('_PORTAL') ? null : 'SALES',
        manager: role.endsWith('_PORTAL') ? null : 'Example Manager', backup: null, onLeave: false,
        createdAt: '2026-01-01T00:00:00Z', version: 'v1' };
      let saves = 0;
      await page.route('**/api/**', async route => {
        const req = route.request(), url = new URL(req.url());
        let body = { data: {} }, status = 200;
        if (url.pathname === '/api/auth/me') body = { user: { ...profile, mustChangePassword: false }, permissions: [], csrfToken: 'fixture-csrf', mfa: { required: false, enrolled: false, verified: false } };
        else if (url.pathname === '/api/v1/me/profile') {
          if (req.method() === 'PATCH') {
            const input = req.postDataJSON();
            assert.equal(req.headers()['x-csrf-token'], 'fixture-csrf');
            assert.deepEqual(Object.keys(input).sort(), ['name', 'phone', 'version']);
            if (input.version !== profile.version) { status = 409; body = { error: 'Your account changed. Reload the profile before saving again.', code: 'CONFLICT' }; }
            else { profile = { ...profile, name: input.name, phone: input.phone, version: `v${++saves + 1}` }; body = { data: profile }; }
          } else body = { data: profile };
        } else if (/companies|notifications/.test(url.pathname)) body = { data: [] };
        else if (url.pathname === '/api/v1/me/preferences') body = { data: { theme: 'light', density: 'comfortable', sidebarCollapsed: false, savedFilters: {} } };
        await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      });
      await page.goto('http://127.0.0.1:3000/profile');
      await page.getByRole('heading', { name: 'My Profile', exact: true }).waitFor();
      const name = page.getByRole('textbox', { name: 'Full name', exact: true });
      await name.waitFor();
      assert.equal(await name.inputValue(), 'Profile Example');
      assert.equal(await page.getByRole('textbox', { name: 'Login email', exact: true }).getAttribute('readonly'), '');
      assert.equal(await page.getByRole('button', { name: 'Save profile', exact: true }).isDisabled(), true);
      await name.fill('Discard this change');
      await page.getByRole('button', { name: 'Cancel changes', exact: true }).click();
      assert.equal(await name.inputValue(), 'Profile Example');
      await name.fill('Updated Profile');
      await page.getByRole('textbox', { name: 'Phone number', exact: true }).fill('+91 1234567890');
      await page.getByRole('button', { name: 'Save profile', exact: true }).click();
      await page.getByText('Your profile has been saved.', { exact: true }).waitFor();
      assert.equal(saves, 1);
      await page.reload();
      await name.waitFor();
      assert.equal(await name.inputValue(), 'Updated Profile');
      assert.equal(await page.getByRole('textbox', { name: 'Phone number', exact: true }).inputValue(), '+91 1234567890');
      profile = { ...profile, version: 'external-edit' };
      await name.fill('Stale change');
      await page.getByRole('button', { name: 'Save profile', exact: true }).click();
      await page.getByText('Your account changed. Reload the profile before saving again.', { exact: true }).waitFor();
      assert.equal(saves, 1);
      assert.equal(await name.inputValue(), 'Stale change');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${role} overflow at ${width}`);
      assert.deepEqual(exceptions, []);
      results.push({ role, width, passed: true });
    } finally { await context.close(); }
  }
  console.log(JSON.stringify({ mode: 'intercepted API fixtures; no database writes', passed: results.length, checks: results }, null, 2));
} finally { await browser?.close(); await app.close(); }
