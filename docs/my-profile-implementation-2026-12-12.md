# My Profile — implementation and verification, 12 December 2026

Implemented and released for every authenticated account, without a test-account allowlist or role-name restriction. This includes current/future staff roles and the existing customer/supplier portal roles. Runtime source `962dbca` is deployed as `dpl_HmaibgrRd5VGPU46LWjZRwU63TFY` and promoted to https://mehta-controldesk.vercel.app. Later commits correct API documentation and record release checks; they change no runtime code.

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

The 24 local browser cases intercept API responses and retain values only inside each fixture. Repository/service tests use injected doubles. These fixture tests alone do not prove database persistence. Separate authenticated candidate/public checks below verified the deployed PostgreSQL path.

An initial broader web-test run passed 48 tests but its database-backed connectivity test was blocked by the existing local-database-only guard. That guard was not bypassed. No schema upgrade, email, Make scenario operation or Tally change was performed. During release acceptance, only the existing explicitly labelled test Owner's phone was temporarily edited and restored through the new authenticated API; its audit records are retained.

The C: drive filled during checks. Only generated API documentation was moved intact to the existing D: cache and kept accessible at `docs/api` through a junction. The generated zero-length TypeScript cache was moved off C:. The original C: build also could not resolve the existing cross-drive Next dependencies; the current source subsequently built successfully in the existing physical D: verification workspace. Low C: free space remains an environment risk, not a profile release certification.

## Manual acceptance after release

1. Sign in normally as a staff account; open avatar → My Profile. Confirm details match that user.
2. Change name/phone and save. Confirm the header updates, reload and verify values. Clear phone and save; cancel a subsequent edit.
3. Open two tabs. Save one, then save the stale other tab. Confirm a conflict is shown and typed text is retained until reloading.
4. Confirm email, role, department, manager, backup and availability cannot be changed here. An authorized administrator continues using Users & roles.
5. Repeat with customer and supplier portal accounts. Confirm My Profile works and internal staff assignments/CRM screens remain inaccessible.
6. Verify anonymous users are sent to login; required MFA and first-login password changes still apply. Verify a request with no valid CSRF token cannot save.
7. Verify the existing audit trail records `UPDATE_PROFILE` with actor, timestamp and changed contact fields. Verify password/preferences remain available in Settings.

## Completed live release checks

- Three initial focused commits: `9d2dc76` secure personal API, `96e5723` staff/partner UI, `962dbca` API documentation and implementation report. `dc330c3` subsequently excludes the deferred discount-cap field from generated API documentation.
- Deployed a clean Git archive of `962dbca`, with the pending migration 0090 and all unrelated uncommitted commercial changes explicitly absent. Candidate: https://mehta-controldesk-fz7bqpeel-umang-ratanis-projects.vercel.app.
- Candidate and public checks passed for eight existing labelled staff accounts: Owner, Manager, Executive, Accounts, Logistics Lead, Store Staff, Operations Coordinator and Customer Support. Each used normal password login and its existing test-account MFA policy, self-profile GET, missing-CSRF denial (403), forbidden role-field denial (422), stale-version denial (409) and unchanged save (200, same version). No security setting was weakened.
- Candidate persisted a temporary phone update for the existing labelled test Owner, read it back, restored its original value and read it back again. The existing audit endpoint confirmed UPDATE_PROFILE entries for that actor/record. Real staff contacts and business data were not changed.
- Candidate and public authenticated browsers passed at 1440px and 390px: current user details, disabled unchanged-save button, avatar-menu My Profile entry, no page errors and no horizontal overflow. No API interception was used for these live browser checks.
- Anonymous GET/PATCH returned 401; candidate/public health returned 200. Vercel inspection confirmed the public alias points to the READY deployment above.
- The first candidate verifier attempts encountered ECONNRESET transport errors. Fresh HTTP connections completed the checks; those failed attempts were not counted as passes or hidden as application acceptance.
- A clean-archive test run initially lacked test dependencies, then detected one unreleased `maxDiscount` API-doc property and a source fingerprint mismatch. Reused the existing dependencies, regenerated documentation against the clean release source, and reran all 57 tests successfully. The correction was committed separately; runtime code was unchanged.
- The C: drive filled again during release checks. The historical `.vercel/field-visit-compat-82.tar` build archive was preserved at `D:\Mehta-ControlDesk-Cache\field-visit-compat-82.preserved-12dec.tar` with SHA256 verified before/after. No business data or backup was deleted.

Limits: actual customer/supplier portal-account acceptance remains pending; those roles passed the local browser/security fixtures. Existing local-database test limitations, low C: capacity and the broader project's outstanding acceptance work still apply. These results certify this scoped profile release, not every CRM workflow.
