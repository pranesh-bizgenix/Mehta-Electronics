# Labelled test-account MFA renewal — 12 December 2026

## Result and authorization

The user explicitly selected **MFA only for explicitly labelled test staff accounts; keep passwords and permissions**. The previous test-account allowlist had expired: normal Owner-test password login succeeded, but its MFA status was required/enrolled/unverified and the protected connector endpoint returned 403. This was the existing MFA gate, not a new connector-permission defect.

The existing `MFA_TEST_EXEMPT_ACCOUNTS` production configuration was renewed for the same eight verified test identities. Before renewal, a read-only database check confirmed their exact IDs, emails, active status, roles and `TEST_` names; all addresses end in `@test.local`. Existing policy still requires the exact ID/email/name/status match. The renewed entries expire **19 December 2026 at 10:10:13 am IST** (`2026-12-19T04:40:13.949Z`). No wildcard, domain-wide exemption or permanent MFA bypass was added.

No password, role grant, MFA enrollment/secret/recovery code, global MFA switch, Make credential, email approval or database schema was changed. Existing real-staff MFA policy remains unchanged. This deployment updated only the existing production test-account allowlist. No local environment file was modified.

## Release

- Source: clean committed `b4dd44d` archive; deferred discount work and migration 0090 excluded.
- Deployment: `dpl_C8DVgCukfvdyLPmZ2mRJToxoRRRj`.
- Candidate: `https://mehta-controldesk-ndj2d2hcp-umang-ratanis-projects.vercel.app`.
- Candidate health, normal password login, protected connector progress, company lookup, Outbound Drafts and supplier PO page checks passed before promotion.
- Promoted to `https://mehta-controldesk.vercel.app` after those checks.

## Verification

| Check | Result and limit |
| --- | --- |
| `node --test test/mfa-test-account-policy.test.js` | All three tests passed: exact reserved identities, non-matching/real/inactive accounts excluded, expiry enforced. |
| Private read-only identity preparation | Eight existing labelled accounts verified; no database mutations. |
| Private live session-boundary check | Owner-test normal password login 200; `mfa.required=false`, original enrollment retained; protected connector endpoint 200. |
| Private eight-role live endpoint check | Eight password logins with no MFA challenge; all **72** permission-boundary checks passed. Expected restrictions remained 403. |
| Private resumed browser checks | **14** read-only live screen checks passed: seven workflow screens at 1440 px and 390 px; visible heading, no observed API/page errors or page-wide overflow. Two additional anonymous protected-API checks correctly returned 401. |
| Production build | TypeScript, design tokens and all 70 generated pages passed. |

Browser screens: Incoming Requests, Orders, Stock Checks, Procurement, Accounts Incoming, Support Operations and Outbound Drafts. These are read-only automated browser checks, not every button/form, a recorded manual demo or real email delivery acceptance. No actual email was sent and no business record was changed by these checks.

Private identity, environment and session evidence stays ignored under `.vercel/acceptance`; no credential value or password is included in this report or Git. An initial private helper-generation command had a PowerShell quoting error and made no change; the corrected file-based helper passed syntax validation and ran successfully.

## Remaining agenda

This removes the test-login blocker only. It does not authorize Make's pending stored-credential step or fill the empty supplier-document business settings. The explicitly deferred discount migration, full restore/load/client acceptance and real automation/email delivery remain outstanding as described in the earlier acceptance report. The connector status remains 1.3.19 with its last reported completed sync dated 10 December; fresh 12 December source completion was not certified by this login/configuration task. Tally was not restarted and no write operation was enabled.

Only this report and `docs/client-plan-implementation.md` changed in Git. No new application code, model, route, permission, migration or test was needed: the existing MFA exception policy and its tests were reused.
