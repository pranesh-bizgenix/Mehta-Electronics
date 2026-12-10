# CRM acceptance work — 10 December 2026

This is a progress and evidence record, not whole-system acceptance. Tally writes/two-way sync remain excluded. Existing approved commercial settings are retained. Make remains inactive; no live email has been sent during these checks.

## Plan and release boundaries

1. Check current connector, company identity, database and automation state.
2. Complete focused document/UI fixes and verify existing department permissions.
3. Add configurable customer discount ceilings without changing existing net prices or contracts.
4. Verify stock booking, waiting, inspected receipts, reconciliation and dispatch in an outer rollback transaction.
5. Check Make handoffs and document sending ownership, preserving its existing acknowledgement.
6. Release only independently verified changes; report remaining configuration and acceptance blockers.

The user explicitly retained the ten-minute backup freshness limit and instructed that the database upgrade remain pending. Migration 0090 and the customer-discount feature therefore must not be included in a production release until that guard passes. No backup check is bypassed.

## Reuse and additions

| Already existed and reused | Addition and reason |
| --- | --- |
| Customer controls, pricing classes, commercial-policy JSON, approved reference levels, rate contracts, quotation/order validation and audit logs | Optional per-customer percentage ceiling; explicitly configured favorite-category ranges in the existing policy JSON; an opt-in `CUSTOMER_DISCOUNT` strategy. These concepts were not represented by the existing net-price/history tiers. No threshold is seeded. |
| `crm_customer_controls` | Pending migration `0090_customer_discount_ceiling.sql` adds one nullable checked `max_discount` column. No separate category column/table: the category is derived from confirmed ranges. |
| Existing quotation/editor pricing action and customer-management forms | Expose the ceiling and configured pricing strategy; apply a reference price with its permitted discount. Existing legacy pricing fingerprints remain unchanged. |
| Existing connector queue, authenticated chunk-start endpoint, immutable sync ID, company/GUID checks and resumable chunks | Recover specifically from a stale job reference after re-pairing. Retain package identity/scope, remove only the unavailable job hint, and use the server's current job. Other forbidden/not-found errors are not retried this way. |
| Existing outbound attachment store and draft/approval/send pipeline | The 9 December manual supporting-PDF changes are retained and regression-tested; no duplicate attachment table or sending pipeline. |

The optional pricing field is read through the existing row's JSON representation during the rollout, so an older schema retains legacy pricing. Customer-control writes detect field availability; ordinary changes remain supported, while a non-null new ceiling is blocked with `CUSTOMER_DISCOUNT_UPGRADE_REQUIRED` until migration. SQL/data errors are not swallowed.

## Verified evidence

- `node --test` focused workflow regression selection: **427 tests passed**, zero failed/skipped. Covers reply standardization, department access, delivery ownership, manual attachments, document drafts, purchasing/PDF calculations, bulk invoicing, intake contracts and stock-booking domain/access checks. These are not a claim of live branch delivery.
- `node --test test/api-documentation.test.js`: **24 passed**, including regenerated artifact freshness, official Postman v2.1 schema validation, secret-free environments and offline reference usability.
- `node scripts/generate-api-docs.mjs --check`: **642 operations / 79 groups**, passed after regeneration. An initial stale-artifact failure was corrected; it is not counted as a passing initial run.
- Release API artifacts were generated and tested against the release controller, excluding the pending discount field. The working-tree artifacts retain that local feature's documentation separately; no migration is included in the release.
- Customer pricing/domain selection after the rollout compatibility fix: **25 passed**, including ceiling authority, exact boundaries, stale binding rejection, contract precedence and old-schema behavior.
- Production frontend build in the existing D: cache mirror: **70 pages generated**, compilation and TypeScript passed with two workers.
- Compiled, fully intercepted desktop/mobile browser checks: document review **8 groups**, operational pages **14**, bulk invoicing **8**, invoice source lines **6**; all passed. No listener, database, Make call or real send was used in these browser fixtures.
- `powershell -File scripts/verify-connector-upload-recovery.ps1`: in-process captured HTTP test passed for stale-job recovery, immutable scope, single append/finalize and rejection of unrelated/forbidden cases. No real endpoint/profile is used.
- Connector service publish succeeded. Installed **1.3.15** into only `new-mehta-data-2027`, with hash-checked files and a previous-file backup under `D:\Mehta-ControlDesk-Backups\Connector\1.3.15-20261210T052409`. Pairing, queue and checkpoints were preserved; Tally was not restarted. Successful fresh import acknowledgement remains to be verified.
- Native Tally HTTP responded with 200 in approximately 107 ms. This demonstrates availability, not import completion.
- Authorized RDS rollback verification: stock booking/receipt/reconciliation/dispatch **14 passed**; captured document-mail pipeline with a labelled temporary supplier PO **24 passed**, one captured provider call and zero real sends; bank reconciliation **12 passed**, with a second transaction confirming cleanup. No test settings or source fixtures were committed to business tables.
- Additional price/bank tests: **21 passed**, including synthetic 15,000-row CSV/XLSX/PDF validation. The actual supplied level-wise workbook preview read **13,730 rows on each of five sheets** and produced repeat-stable fingerprints, but publication is blocked by product matching and unit/quantity/discount review issues. Nothing was imported or published.
- New connector progress SQL: **5 rollback checks passed**, including a repeat-safe chunk count, zero indexed records during delivery, no XML/credential hashes in status and rejection of another connector's append. The compiled progress UI passed **6 desktop/mobile groups**, including 15-second polling and a separate indexing label.
- Live health sample: **15/15 HTTP 200**, concurrency five, median 330 ms, maximum 843 ms. This small read-only health sample is not full-site load acceptance.

## Current blockers and unverified acceptance

- Migration 0090 is not applied. The user declined extending the ten-minute backup window and left the upgrade pending. The unfinished read-only backup attempt was stopped; completed backups were not deleted. Keep this feature out of the live release.
- The first stock rollback run exposed the pending-column dependency; compatibility was fixed and the subsequent 14-check workflow passed. This verifies database behavior using labelled source fixtures, not a complete real-data client acceptance demo.
- Document-mail candidate queries passed for all nine document categories. The existing-source verification is blocked by unconfigured supplier-document settings. The explicit rollback-only fixture subsequently passed the full captured-provider path using normal settings, vendor, document, approval and send validators; live business settings remain unchanged.
- The current MEHETA scenario is OFF. Its saved schedule restricts a 900-second schedule to a narrow 00:51–00:52 window. That is not verified regular polling.
- Sales HTTP modules 116/117/118 and Operations/Accounts modules 229/235 point to old CRM company `84409d59-74f3-4793-8e9d-a0bf7b2c0c8e`. The new imported company is `7272c73b-f6a5-46ee-93fe-d87ee2a6c336`; native GUID matches, but these remain distinct CRM company scopes.
- The existing Make connection's December credential is allowed only for the old company and expires at **2026-12-10 23:59:59 IST**. A replacement credential was provisioned through the normal Owner API, with the same permissions/rate/IP controls and only the old/new entries of the same native company. Read authentication passed for both scopes. It expires **17 December 2026, 23:59:59 IST**; its secret is retained only in an ignored private file. Make's stored connection has not been updated: the connected tools cannot edit stored secrets and automatic approval review blocked launching Chrome for that action. No credential/company alias, raw-secret blueprint header or authorization bypass was introduced. Do not change the delivery URLs or claim new-company Make acceptance until the stored connection is verified.
- Sales modules 116 and 118 still have explicit paused-delivery filters; module 117 retains a separate legacy compatibility filter. These filters, the restricted schedule, branch delivery and reply ownership require coordinated acceptance. MEHETA has not been activated or changed during this work.
- Real incoming-email acceptance, live delivery, full role-by-role client walkthrough, supplier-specific extraction, representative import/source reconciliation, load/restore checks and client handover are not established by the focused tests above.

## Changed areas

- Customer pricing: `src/modules/customers/{domain,commercial,service}.js`, `src/modules/operations/operations-{controller,repository,service}.js`, customer-management UI/types and `discount-policy-fields.tsx`.
- Connector: `connectors/tally-windows/Directory.Build.props`, core `Services/ApiService.cs`; captured transport verification in `test-support/connector-upload-recovery.cs` and its PowerShell runner.
- Verification: `test/customer-discount.test.js`, `scripts/migrate-customer-discount-ceiling.mjs`, document-mail rollback verifier, existing document/UI/API regression changes from 9 December.
- Pending migration: `database/postgres/migrations/0090_customer_discount_ceiling.sql` only.

Private credentials, client XML, operational backup/install diagnostics and screenshots remain outside Git. No test result in this report certifies absence of every possible defect.

The customer-discount source/UI/migration work remains local and excluded from the production release. Setup 1.3.16 adds safe empty-code validation and is built separately; the running reader remains 1.3.15 while its import proceeds. The pairing observed at 11:50 am IST had received all 301 chunks but was replaced at 11:54:54 am while indexing. Its receipt counts must not be reported as the replacement pairing's progress.

## Release and import follow-up

- The replacement pairing `d9968ae0-17d5-4f95-8d4b-b59cae02474a` received all **301 chunks**. At **12:22 pm IST**, its job reported **1,738 indexed records**, 24 dataset receipts and `Indexing retained XML`. Partial receipts represent checkpoints; they are not proof that the entire import is complete.
- Pairing now takes an existing-installation transaction lock and rejects replacing a connection with a recently progressing import. The new pairing code remains unused and the existing token remains valid. Completion, an actually stalled job or explicit revocation still permit recovery. **Seven rollback checks passed**; no production pairing was changed by those checks.
- Fourteen focused source commits were pushed as `5af4b16`. The first isolated Vercel candidate built, but failed database startup and was **not promoted**. Read-only verification found migration 0089 had been packaged with LF endings, while its existing RDS checksum matches the original CRLF file. Preserving those exact original bytes and the Git attribute fixes the release artifact; no SQL or recorded database checksum is changed. The pending 0090 remains excluded.
- Low disk space was relieved by moving only the pip software cache to D: with a junction at the original location. All **3,370 files / 3,974,036,448 bytes** were SHA-256 verified; C: then had approximately 4 GB free. Tally company files, completed backups and browser profiles were untouched.

The corrected committed snapshot `613a500` passed read-only comparison of all **89 migration checksums**, with no pending migration bundled. Vercel candidate `dpl_GmTfzvdGH2fwgsM2wZrm8cNxKb96` passed health, password login, authorized connector/upload metadata and the connector, outbound and supplier-PO page HTTP checks. It was promoted to `https://mehta-controldesk.vercel.app`, where the same checks passed again. These smoke checks do not replace the captured browser and workflow verification above.

The reader's retained package reported a network-send failure at 12:22 pm IST and its existing exponential retry scheduled 2:42 pm. Its XML and checkpoints remain intact. The existing connector-authenticated `finalize-status` API is being used to resume that same session; no re-pair, duplicate upload or successful checkpoint is fabricated. Final import completion is still pending verification.

### Availability follow-up, approximately 12:35–12:40 pm IST

The broader live Owner navigation scan passed the dashboard, notifications, performance, reports, My work and customer portal/PO pages before the incoming-request and customer visits timed out. This is a partial scan, not full-site acceptance. The six dedicated desktop/mobile checks above remain valid, but do not establish continued availability under concurrent import work.

The extra navigation scan and manual import loop were stopped. Read-only database observations showed eight connections against a limit of 79, no blocking locks, and a visibility-index INSERT running for several minutes; connection-count exhaustion was not demonstrated. Subsequent direct database checks intermittently failed with `DATABASE_UNAVAILABLE` / connection timeout. TCP reachability alone does not prove PostgreSQL query availability. A new health sample recovered HTTP 200 once; sustained recovery is not established.

AWS denied the current IAM identity's `cloudwatch:GetMetricStatistics` request, so free RDS storage, memory and CPU/credit metrics were not verified. No cloud configuration, instance restart or database integrity guard was changed. Local C: had about 3.4 GB free; this is separate from unverified RDS storage.

After backing up and checksum-verifying the queued package metadata, only `nextAttemptAt` was moved from 2:42 pm to approximately **12:41 pm IST**. Source identity, XML, attempt history, sync-job ID and all successful checkpoints were unchanged. The normal reader will resume its existing session. The last verified indexed count before the connectivity interruption was **2,738**; a complete current sync must not be claimed from this report.
