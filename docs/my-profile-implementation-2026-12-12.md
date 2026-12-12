# My Profile — implementation and verification, 12 December 2026

Implemented locally for every authenticated account, without a test-account allowlist or role-name restriction. This includes current/future staff roles and the existing customer/supplier portal roles. This change has not been committed, pushed or deployed.

## Behavior

- Staff: avatar menu → My Profile. Also available from navigation/search and the existing Settings account card.
- Partners: portal header → My Profile. Their personal profile and Settings are permitted destinations without opening internal CRM screens.
- Edit full name and optional phone; save and cancel changes. Login email is read-only.
- View role, status and account-created date. Staff can also view their department, manager, backup person and availability. Partner responses omit internal staff assignments.
- Existing Settings retains password changes and appearance preferences. Profile displays the current session's MFA enrollment/requirement; it does not change security policy.
- Successful save refreshes the session so the name/avatar header reflects the update. No passwords, tokens or permission matrix are returned by the profile response.

## Reuse and minimal additions

| Reused | New addition and reason |
| --- | --- |
| Existing `users` columns and relationships | Dedicated `/profile` page: previously personal account information existed only in Settings |
| Existing session, MFA, forced-password-change and CSRF gates | GET/PATCH `/api/v1/me/profile`: there was no safe self-service contact endpoint; administrative user-edit APIs require privileged access |
| Existing transaction runner and append-only audit log | Layered profile repository/service/controller, with `UPDATE_PROFILE` audit action in the existing log |
| Existing shared controls, Settings and partner boundary | Narrow partner allowlist entries for these two self-only operations and `/profile` navigation |

No new tables, columns, migrations, permission keys, role definitions, services/listeners or external integrations.

## Server-side controls

The target is always the authenticated session user's ID; callers cannot supply another target. The strict body accepts only name, phone and the last-read version. Email, role, department, status and administrator-managed fields are rejected. Validation also rejects prototype-named unexpected keys after a focused strict-object validator correction.

Saving locks the existing user row, rechecks active status, compares its exact database timestamp version, updates only contact fields, and records the audit in the same transaction. A stale/repeated write conflicts rather than overwriting an intervening edit. Unchanged saves perform no update or duplicate audit. Audit errors roll back through the existing transaction runner.

## Files changed

- `apps/web/app/(app)/profile/page.tsx` — profile form and read-only account/security details.
- `apps/web/app/(app)/settings/page.tsx` — profile link.
- `apps/web/components/shell/app-shell.tsx`, `nav-config.ts` — shared account menu/navigation and partner personal-page access.
- `apps/web/features/portals/navigation.ts`, `partner-portal.tsx` — safe partner destination and profile entry.
- `src/modules/admin/profile-service.js` — repository, service and controller.
- `src/modules/container.js` — register the controller in the existing app.
- `src/portal-policy.js` — permit only GET/PATCH of the session-owned profile for partners.
- `src/core/schema.js` — strict object keys use own-property checks.
- `test/profile.test.js`, `apps/web/test/profile-navigation.test.mjs` — new focused tests.
- `scripts/verify-profile-ui.mjs` — repeatable browser fixture checks on the existing combined server.
- `docs/api/{openapi.json,route-inventory.json,coverage.json,index.html,Mehta-ControlDesk.postman_collection.json}` — regenerated documentation for the two endpoints.
- `docs/client-plan-implementation.md` and this report.

The unrelated pre-existing customer discount changes and migration 0090 remain separate and were not released or migrated.

## Verification

| Command / check | Result |
| --- | --- |
| `node --test test/profile.test.js test/portal-policy.test.js test/portal-contracts.test.js apps/web/test/profile-navigation.test.mjs test/api-documentation.test.js` | All 57 tests passed, including API reference browser checks |
| `node apps/web/node_modules/typescript/bin/tsc --noEmit --incremental false --project apps/web/tsconfig.json --pretty false` | Passed after correcting the profile icon type |
| `node scripts/generate-api-docs.mjs` | Passed; 644 operations, 79 groups, 7 feature-flagged operations |
| `node scripts/check-tokens.mjs` from `apps/web` | Passed |
| Production Next build in the existing D: verification cache using current copied UI/public source and `.next-profile-12dec` | Passed; `/profile` generated |
| `node scripts/verify-profile-ui.mjs <existing D: verification web directory>` with `NEXT_DIST_DIR=.next-profile-12dec` | 24 browser cases passed: 12 role cases × 1440/390px; save/cancel/reload, CSRF header, stale conflict, no page errors or horizontal overflow |
| `git diff --check` | Passed |

Browser tests intercept API responses and retain values only inside each test fixture. Repository/service tests use injected doubles. They do not claim actual PostgreSQL persistence, real account changes or production acceptance.

An initial broader web-test run passed 48 tests but its database-backed connectivity test was blocked by the existing local-database-only guard. That guard was not bypassed. No schema upgrade, production account update, email, Make scenario operation or Tally change was performed.

The C: drive filled during checks. Only generated API documentation was moved intact to the existing D: cache and kept accessible at `docs/api` through a junction. The generated zero-length TypeScript cache was moved off C:. The original C: build also could not resolve the existing cross-drive Next dependencies; the current source subsequently built successfully in the existing physical D: verification workspace. Low C: free space remains an environment risk, not a profile release certification.

## Manual acceptance after release

1. Sign in normally as a staff account; open avatar → My Profile. Confirm details match that user.
2. Change name/phone and save. Confirm the header updates, reload and verify values. Clear phone and save; cancel a subsequent edit.
3. Open two tabs. Save one, then save the stale other tab. Confirm a conflict is shown and typed text is retained until reloading.
4. Confirm email, role, department, manager, backup and availability cannot be changed here. An authorized administrator continues using Users & roles.
5. Repeat with customer and supplier portal accounts. Confirm My Profile works and internal staff assignments/CRM screens remain inaccessible.
6. Verify anonymous users are sent to login; required MFA and first-login password changes still apply. Verify a request with no valid CSRF token cannot save.
7. Verify the existing audit trail records `UPDATE_PROFILE` with actor, timestamp and changed contact fields. Verify password/preferences remain available in Settings.

Live persistence and authenticated production checks remain to be completed after release. There is no claim of 100% live end-to-end verification.
