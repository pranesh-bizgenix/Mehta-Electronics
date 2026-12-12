# CRM agenda verification - 12 December 2026

This is an evidence report, not whole-project production acceptance. The fixes below are released; unresolved requirements are listed separately.

## Released changes

- Customer drawers have unique form IDs. Save cannot submit a retained form from another screen. Invalid submissions focus and reveal the relevant field.
- New customer selects the existing CRM workspace and stops the imported-table component behind the form. The public create-to-immediate-edit flow subsequently passed without a reload; the contact survived reload.
- Profile contact updates use `FOR NO KEY UPDATE NOWAIT`. Existing foreign-key references do not block them; a conflicting account edit returns the existing 409 error family with `PROFILE_UPDATE_BUSY`, instead of waiting indefinitely. Session ownership, permissions, version checks, audit and rollback remain enforced.
- Company dropdowns use ordered, limited probes of the existing cache primary key. The previous materialized DISTINCT query was observed reading for minutes during indexing. The replacement uses an Index Only Scan, preserves native identities and activity flags, and requires no migration. Three authenticated public reads took 410-449 ms after release; this is a small smoke sample, not a load-test result.

Runtime commit: `881df9d`. Production deployment: `dpl_C6QKKw7QhqnmkdzRQinXmRUTs9rq`, promoted after candidate checks. Public URL: https://mehta-controldesk.vercel.app.

## Verification evidence

| Check | Result and scope |
| --- | --- |
| Initial targeted regression | 114 passed, including local unreleased discount tests; 10 database-backed cases refused the existing local-only test guard. This was not an overall passing suite or acceptance of the unreleased pricing upgrade. |
| Intake, replies, department permissions and PDF validation | 200 passed across the four department contracts, reply standardizer, reply access/content and PDF validation. No real email was sent. |
| Profile and company-selector regressions | 17 passed. |
| `VERIFY_AUTHORIZED_RDS_ROLLBACK=true node scripts/verify-profile-locks.mjs` | Two real database sessions verified compatible reference locks and prompt conflict rejection. SELECT locks only; both transactions rolled back. |
| `node scripts/verify-tally-company-selector.mjs` | Both route aliases returned identical results. Actual database plan used the existing primary-key Index Only Scan with at most one cache row per company. Read-only transaction. |
| `node scripts/verify-customer-management-ui.mjs --existing-server --output <evidence-folder>` | 13 browser fixture checks passed locally and on the final candidate: workspace selection, form isolation, validation focus, address book, activities, opportunities, history, classification, duplicate review and mobile layout. API responses were intercepted; this does not prove persistence. |
| Public customer persistence | Normal labelled Manager login, real UI create and immediate edit, reload persistence, then inactive/contact archive/billing rejection cleanup passed. No actual customer was changed. |
| Staff permissions | Eight existing labelled roles passed 72 read-only endpoint boundaries. Operations Coordinator needed one network retry; the first attempt is retained as failed evidence. |
| Page sweep | 65 enabled pages passed at 1440 px and 390 px: 130 checks, plus two anonymous API denials. Six email-automation screens returned their deliberately configured 404 at both widths. The original sweep report retains these 12 results; they are not broken enabled pages. The sweep preceded the final incremental fixes; the changed customer screen was separately verified. This is not every button or every client-specific role assignment. |
| `VERIFY_AUTHORIZED_RDS_ROLLBACK=true node scripts/verify-support-sales-handoff-rds.mjs` | Nine passed: review gate, exact quantity/item/assignee, canonical enquiry link, unchanged retry, changed retry rejection, one notification, audit and closing. No test business rows retained. |
| `VERIFY_AUTHORIZED_RDS_ROLLBACK=true node scripts/verify-bank-reconciliation-rds.mjs` | 12 passed: account/statement review, immutable source, exact balances, duplicate import, independent matching, partial allocation, capacity protection, branded PDF and metadata-only audit. Rollback independently verified. No bank transfer or actual receipt confirmation. |
| `VERIFY_AUTHORIZED_RDS_ROLLBACK=true node scripts/verify-document-mail-rds.mjs --fixture-supplier` | 24 passed. All document-purpose candidate queries, approved supplier PO, generated PDF, manual PDF attachment, draft persistence, independent approval, stale-send rejection, one captured provider call under retry, sent history and audit. Real emails sent: zero. All changes rolled back. The standardizer used its explicit RAW_FALLBACK fixture; this does not verify a real OpenAI call or external mail delivery. |
| Stock booking walkthrough | Nine checks completed: waiting, full/partial booking, idempotency, release, pending quantities, competing orders, partial dispatch and Accounts denial. The full rollback run was stopped after it held a shared customer lock too long. It was not counted as a complete pass. Its database transaction was confirmed gone. A bounded receipt-only result is recorded below when available. |
| Build and syntax | Next production verification build with TypeScript and all 71 pages passed. Full syntax lint passed. A Turbopack cross-drive dependency-resolution attempt failed first; the existing physical D: verification snapshot was built with webpack. |

## Connector and source data

- The existing Windows profile had no connector ID or protected credentials. Re-pairing used the normal Owner-authenticated API and existing connector configuration/DPAPI code. Windows administrator consent was required to replace the protected file. An initial save-helper PowerShell overload error was corrected before replacement. The queue, sync checkpoints, Tally data and reader process were preserved.
- Reader 1.3.19 resumed heartbeats and upload/indexing activity. TallyPrime was initially closed. Automatic approval review blocked this agent's launch command; the user opened Tally, after which port 9000 responded and the reader reported it reachable.
- The earlier completed 12 December import was independently verified: 26 dataset receipts, 5,279 ledgers, 15,490 stock items, no quarantines and all 25,886 expected voucher identities retained. This is completed-import evidence, not a claim that the repaired connection's newer upload has finished.
- The repaired connection was still indexing retained XML at the last check. Its successful-sync timestamp must not be advanced manually or inferred from heartbeats. Existing source records remain available.

## Remaining acceptance requirements

1. Finish the stock/procurement/receipt/reconciliation acceptance that was not completed by the interrupted full run. The separate receipt-only check failed after 231 seconds with PostgreSQL `57014` (statement timeout), inside `tally_refresh_visibility_current()` while inserting the derived current-cache row from `tally_visibility_capture()`. Its five-minute outer limit was not reached; the existing statement safety bound stopped it first. Rollback was independently verified. No receipt assertions were counted as passed. Resolve this cache-write performance failure and rerun; do not increase guards or claim this is a completed flow. Keep tests bounded and do not run live customer writes concurrently with rollback fixtures that hold shared identity locks.
2. Obtain a completed storage receipt for the repaired reader's current import, then verify its records and field coverage. Investigate continuing large-import I/O/timeouts if they persist. No infrastructure capacity or representative load sign-off was obtained.
3. Customer discount ceiling migration 0090 and related existing local WIP remain unapplied, uncommitted and unreleased. The user's ten-minute full-backup limit and decision to leave the upgrade pending remain in force. No ceiling, category threshold or commercial policy was invented.
4. The user will connect a new Make scenario, but its URL/ID has not been provided. Old MEHETA remains inactive and unchanged. Real incoming-email branches, bank-email routing, source-thread delivery and Make/CRM duplicate ownership require that integration and actual controlled deliveries. Captured-provider and contract tests do not replace them.
5. Exhaustive client role acceptance, every document template's visual acceptance and representative import/load/recovery testing are not certified by these scoped results. Existing reference-sheet/customer PO comparison tests passed, but unresolved real item matches require review rather than automatic guesses.

## Files and integrity

Changed runtime: `apps/web/features/customers/customer-form.tsx`, `apps/web/app/(app)/customers/page.tsx`, `src/modules/admin/profile-service.js`, `src/tally-read-routes.js`.

Tests/verifiers: `test/profile.test.js`, `test/tally-company-selector.test.js`, `scripts/verify-customer-management-ui.mjs`, `scripts/verify-profile-locks.mjs`, `scripts/verify-tally-company-selector.mjs`.

No migration was added or applied for these fixes. Existing pending migration 0090 was excluded from every release artifact. No new table, route, permission, sender, role or automation switch was introduced. No Tally write was performed. Existing temporary QA customers were inactivated, their contacts archived, and billing approval rejected through the existing audited services; history was retained. Private credentials, recordings, diagnostics and temporary pairing files remain excluded from Git.

Commits: `ef23e2d` customer form targeting/validation; `6344231` browser regression; `c93475e` profile lock handling; `9ffa91d` company-selector performance; `881df9d` creation workspace. Later verifier/report-only commits do not change the deployed runtime.
