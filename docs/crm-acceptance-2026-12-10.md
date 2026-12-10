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
- Setup: `connectors/tally-windows/TallyConnector.Setup/PairingForm.cs`; safe empty-code handling is built in 1.3.16, with installation deferred while the active 1.3.15 reader processes its retained package.
- Progress and pairing: `src/connector-store.js`, `apps/web/app/(app)/tally/connector/page.tsx`; existing upload/job metadata, active-import pairing protection and explicit delivery/indexing labels. The progress and pairing RDS verifiers and compiled progress-browser check reuse existing structures.
- Shared company lookup: `src/tally-read-routes.js`, `test/tally-company-selector.test.js` and corresponding regenerated release API artifacts.
- Release packaging: `.gitattributes` and original byte preservation for already-applied `0089_order_stock_booking.sql`; this is not a new migration or a database checksum edit.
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

### Company-selector performance finding

Seven exact, read-only company-selector queries had run for over a minute; only those matching stalled SELECT statements were cancelled. No import write, stock movement or business transaction was cancelled. `EXPLAIN`, without executing the old lookup, showed that its correlated EXISTS selected a full `tally_visibility_current_cache` scan for each company. The replacement reads distinct company IDs once through an existing index, retaining all companies, the same activity flag, native names, display-name repair and ordering. No index, schema, setting or permission was added. Eighteen selector/import-coordinator/streaming/batch tests and 24 release API-documentation tests passed. A direct read-only RDS execution attempt failed with `ECONNRESET`, so actual latency improvement is not yet verified. Source and API artifacts were committed and pushed as `b606b14`; candidate verification and promotion are pending at this checkpoint.

The reader's normal retry subsequently failed with **Database is unavailable**, retaining attempt history and scheduling approximately **2:23 pm IST**. Do not describe the earlier retry rescheduling as a successful import. Further direct checks reported `DATABASE_UNAVAILABLE` / `CONNECT_TIMEOUT`. At that checkpoint, sustained database availability remained the acceptance blocker; the following section records the subsequent recovery.

### Recovery and live recheck, 12:47–12:57 pm IST

The company-selector fix passed the candidate health/password-login/upload-metadata/page smoke checks; its actual company endpoint returned both company entries in **279 ms**. Deployment `dpl_897whMaEMb9iu4MBS1LUNisnKDTs`, source `b606b14`, was then promoted. The public URL passed the same checks, with the company lookup at **285 ms**. The old `/tally/read-companies` alias exists in the underlying router but is not exposed as a public Next page; deployed verification uses the supported `/api/tally/read-companies` endpoint. No permission or API contract was expanded.

The saved import resumed through the existing connector-authenticated checkpoint API. At 12:54 pm, all **5,279 native ledgers** were indexed, and stock-item indexing had started. This demonstrates recovery and committed progress, not completion of stock and voucher indexing. Occasional transport resets were retried against the same immutable session.

The post-fix live Owner navigation/render scan completed **114 checks: all 57 enabled staff navigation screens at desktop 1440 px and mobile 390 px**, excluding the explicitly out-of-scope Tally-write screen and disabled email-automation pages. All returned HTTP 200, with a visible main heading, no observed API 4xx/5xx or page exception, and no page-wide horizontal overflow. The previously timed-out Incoming Requests and Customers pages passed. This scan did not click every button, exercise every form state or certify every role's business workflow.

All **eight existing verified test accounts** passed a normal password-login and connector-management permission check. Owner was allowed and the other seven roles were denied, consistently with the effective permission matrix. No role, password or MFA setting was changed. This narrow live check does not replace full role-by-role client acceptance.

An existing approved **TEST DEMO** invoice was opened through its deployed deep link. Preview rendered a visible one-page PDF canvas, and the actual Download PDF button saved a valid **58,610-byte** PDF. The sample remains explicitly a draft; its simulated dispatch and unconfigured sample company details still block real issuance. Only PDF-access audit records were added. Files and screenshot are under `C:\Users\aahan\Downloads\Mehta-ControlDesk-QA-10Dec`, outside the project. Initial overly strict label matching and network-response-body capture were corrected in the private QA harness; they were not product defects. One navigation timeout was observed during the preliminary attempt; the successful run waited for the actual page controls and rendered PDF. This is evidence for this retained sample, not every PDF type or real invoice.

### Afternoon continuation and reader 1.3.17

The tool connection stalled for over an hour during packaging/verification. The four-hour target was missed; no completion was fabricated. On recovery, the same retained session was still present, with all masters complete and voucher indexing unfinished.

Connector [1.3.17](tally-connector-1.3.17.md) adds bounded pending-indexing cycles using the existing queue. Captured transport tests passed; Setup and Service published successfully. A guarded installation backed up the old program files, verified all 38 replacement hashes, preserved pairing and checkpoints, and restarted only the selected reader. The live CRM confirmed version 1.3.17 and the unchanged active connector ID. During a subsequent interactive Install attempt, Windows denied terminating the service process; it remained running. A changed apphost matched the same release's bundled self-contained 1.3.17 executable, and the remaining installed files retained their verified hashes. Tally was not restarted.

A new pairing request created during the active import was correctly refused by the server-side safeguard, leaving the existing connection intact. The selected new, unpaired CRM entry caused the apparent contradiction. The connector page now defaults to an active entry with an observed heartbeat, labels options with their connection state/machine, and prominently offers **View the active connection** for unused or expired pairing requests with an existing matching profile. No pending request or history was deleted.

The updated progress-page checks passed **eight desktop/mobile groups**. Release `30071d5` was committed, pushed, candidate-checked and promoted as `dpl_BrZvNqudqjyFVLdiC1CVKBUZ6iG4`. Public health/login/connector/page smoke checks passed. Two additional live browser checks verified the correct default selection and navigation from the unused pairing request to the existing reader without re-pairing. The deferred pricing feature and migration 0090 remain excluded.

At approximately 3:02 pm IST the temporary manual finalization helper was stopped. The Windows reader then independently advanced from **15,250** to **20,500 generic vouchers** by 3:18 pm, with no current saved error and its original package still pending. This verifies normal reader-driven progress across bounded cycles, not just progress from a maintenance helper. Final source counts and the stored acknowledgement still require confirmation.


### Network interruption and retained-package retry, 3:35-3:38 pm IST

The reader reached **22,750 of 25,886 generic vouchers** before Windows reported `No such host is known` for the public CRM address. This was a transport/DNS failure, not loss of the source capture or an instruction to pair again. Subsequent Windows DNS resolution succeeded and the public health endpoint returned HTTP 200 in 434 ms. The existing exponential transport backoff had scheduled 5:26 pm IST. After a checksum-verified backup, a guarded compare-before-replace updated **only `nextAttemptAt`** to approximately 3:40 pm IST. Attempts, pairing, package identity, XML and all checkpoints were preserved. No service restart or duplicate upload was initiated.

A separate streaming inspection of the retained original voucher XML confirmed **25,886 distinct native identities**. Its reference stores only hashed keys outside Git. Final acceptance must compare those expected identities with the session's voucher keys across its specialized and generic exports; requiring all rows to originate in the generic payload would incorrectly reject rows already indexed from specialized exports. This source check does not establish that all rows are already stored on the server.


### Completed import acceptance, 3:55-3:58 pm IST

The retained package completed at **10 December 2026, 3:55:19 pm IST**. A read-only repeatable-read acceptance check passed: upload session, import summary and job all report `stored`; all 26 dataset receipts are present; 301 source chunks are retained; zero rows are quarantined. Counts match the retained capture: **5,279 ledgers, 15,490 stock items and 25,886 generic vouchers**. A membership comparison covered **all 25,886 independently hashed native voucher identities, with zero missing**, across the session's voucher index. There are 9 sales orders and 110 purchase orders. The summary's 26,999 structured-voucher count includes 1,113 specialized-export rows and must not be presented as 26,999 unique generic vouchers.

The installed 1.3.17 reader acknowledged success, advanced its successful-sync timestamp, cleared its error and retired its original queue package through the normal success path. No manual checkpoint advancement or queue deletion was used. The retained capture was generated on 9 December; today's successful import timestamp does not change that source-capture date. Immediately after completing it, the reader started its normal next read; at 3:57 pm its new job was verifying native ledgers. That follow-up read is separate and is not yet accepted as complete.

The two documentation commits `7892e08` and `2be93f8` were pushed. The clean 2be93f8 snapshot, excluding deferred migration 0090, was deployed and promoted as `dpl_2yGZFYG9fQrMBJPJLQAyRdB2Eehp`. The initial deployment request encountered a connection reset before upload; its successful retry was candidate-tested before promotion. The public URL then passed health, password login, authorized connector/upload metadata, company-list and connector/outbound/supplier-PO page checks. A further post-import live check passed and reported the completed sync timestamp. This proves this retained import and these checks; the earlier-listed Make, commercial configuration, deferred database upgrade and full client/restore/load acceptance limitations remain.

### Fresh capture, reader recovery and workflow follow-up

A later database outage affected both the deployed CRM and connector delivery. Network reachability did not establish successful SQL authentication: guarded SQL login timed out. AWS denied the existing account permission to inspect the correct Sydney RDS instance, so storage, CPU and the underlying infrastructure cause remain unverified. SQL access and public CRM checks subsequently recovered without an infrastructure change.

The fresh **10 December** capture completed at **5:03:38 pm IST**: 26 dataset receipts, 88 chunks, 5,279 native ledgers, 15,490 stock items and zero quarantines. Its alteration-based voucher delta correctly contained zero changes after alteration 607143; a read-only comparison found all **25,886 expected voucher identities** retained in the current cache. The native reader acknowledged the stored package and advanced its successful-sync timestamp. This is separate evidence from yesterday's retained capture.

Reader **1.3.19** was built from committed source `f86f5e8` and installed with all **38 replacement program-file hashes verified**. Pairing, queue and checkpoints were preserved; only the selected reader restarted, and Tally remained open. Backup: `D:\Mehta-ControlDesk-Backups\Connector\1.3.19-20261210T115844`. Setup is available at `D:\Mehta-ControlDesk-Tools\TallyConnector-1.3.19\TallyConnector.Setup.exe`; its existing profile was selected without clicking Pair or Install. Live metadata reported 1.3.19. Temporary transport failures now use bounded retries and retained queue recovery. A protected running import now displays an explanatory existing-sync status instead of a false connection failure; genuine authorization failures remain errors.

Follow-up verification completed:

- 174 selected workflow/domain/access unit checks; 40 intercepted intake-autofill/review checks across four departments; eight intercepted document-review groups on desktop/mobile; six captured C# transport groups; five Windows pairing-form checks. Captured/intercepted checks are not live provider acceptance.
- Authorized rollback database checks: Accounts 22, bank workflow 12, Support-to-Sales handoff nine, customer PO comparison, stock booking/receipt/reconciliation/dispatch 14, and manual department replies in all four departments. Fixture changes and simulated send receipts were rolled back; no actual email was sent. Reply checks covered assigned staff self-approval, duplicate generation, fallback, edit invalidation and timeline. Their temporary permission grants test the workflow; they do not independently certify every live user's effective grants.
- An initial stock verifier exited with an unsettled top-level await and left a known fixture transaction open. Only that identified abandoned verification backend was terminated; subsequent checks found no retained booking fixtures. The retry passed all 14 checks with rollback. The operational CLI now keeps its process alive until managed rollback settles; existing SQL, lock, idle and database-safety guards remain unchanged.
- PDF/pricing selection: 33 checks passed; three database-dependent checks remained blocked by the existing local-only guard. Quotation browser-print checks passed. One live OpenAI rewrite of synthetic text returned `STANDARDIZED` using the configured `gpt-6.1-terra` model; this was not a real-email delivery test.

Make's main MEHETA scenario remained **off**. Three temporary read-only authentication probes were deleted after use: the selected saved connection returned 401, and the alternatives failed authentication or allowed-origin validation. The replacement CRM credential passes direct authentication, but the secure Make connection request remains pending. Connected tools cannot enter the stored secret, and automatic approval review rejected the desktop browser launch. No raw-secret scenario-header workaround was used. The user elected to retain the current Make workspace, so transfer to Prem Sir's workspace is no longer part of this continuation.

Migration 0090 and its local customer-discount changes remain unreleased under the user's ten-minute backup decision. Existing approved commercial settings remain unchanged. Full live Make branch/reply delivery, exhaustive role-by-role client acceptance, backup restoration, representative load testing and unspecified supplier commercial configuration are still outstanding. Tally write operations remain excluded. These results do not establish 100% CRM completion.
