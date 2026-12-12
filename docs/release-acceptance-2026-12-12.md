# Release acceptance — 12 December 2026

**Decision: verified feature increment released; complete-project production sign-off is still blocked.** The one-hour delivery request does not turn incomplete acceptance into a pass.

## Delivered and verified

1. Supplier RFQ/PO setup is saved through the normal authenticated, CSRF-protected, audited API (settings version 13), following the user's approval to use Tally data, prefixes RFQ/PO and existing purchasing roles. Company formal name, native Company Address collection, email/phone and company-voucher CMPGSTIN were used. No customer/party GSTIN was substituted. The existing brand PNG was reused; draft downloads remain off. No supplier document was issued or emailed.
2. The existing Outbound Drafts composer now offers **Request corrected customer PO** for a source with a linked sales order. The backend derives a professional correction template from the exact saved public comparison and current approved quotation. It does not accept customer prices or order identity from the browser, alter an order, guess an item match, reveal private costs or confirm acceptance.
3. The correction retains the original sender, mailbox, email thread, customer/company scope and assigned-department checks. It requires a different approver under the existing missing-information category. A changed PO/quotation or edited template blocks sending. Refresh rebuilds its facts and clears approval. Existing send gates, checklist, workflow switch, audit and send idempotency remain enforced. The existing rough-text/OpenAI reply and acknowledgement behavior is preserved.
4. A fresh **12 December 10:23:47 am IST** Tally import is independently verified as stored by server and native reader: 26 dataset receipts, 5,279 ledgers, 15,490 items and zero quarantines. Its empty voucher delta retained all **25,886** expected native voucher identities in the current cache, with zero missing. Reader 1.3.19 reported no error and started a subsequent package normally. No re-pair, Tally restart or Tally write was performed.

Tally identifies `CMPGSTIN` as the voucher's company GSTIN in its [documented schema](https://help.tallysolutions.com/developer-reference/release-3-tdl-enhancements-tally-prime/what-are-the-changes-in-xml-tags/). The legal name/address were checked against the exact native company GUID `e3252380-63a5-4828-a91c-6f4f9f4f6092`.

## Reused versus newly added

| Already existed and reused | Added because it was missing |
| --- | --- |
| Drafts, reply contexts, source orders/quotes and their snapshots; existing route and department ownership | One `PO_CORRECTION` purpose in the existing request-kind list; no new database enum, model, route or permission |
| Exact customer-PO comparison engine, current quote/version checks, public snapshots | Pure correction-template helper and persisted comparison fingerprint in existing generation audit metadata |
| Missing-information category, approvals, source refresh, customer checklist, thread and send pipeline | Composer purpose/notice and an optional projection of the existing sales-order link in source choices |
| Audit/activity log and captured-provider rollback verifier | Focused domain/service tests and operational database/browser verifiers |

## Tests and practical limits

| Command/check | Result |
| --- | --- |
| `node --test test/po-correction-reply.test.js test/outbound-replies.test.js test/department-reply-access.test.js test/customer-po-comparison.test.js` | 71 passed |
| `node --test test/outbound-documents.test.js test/delivery-ownership.test.js test/reply-standardizer.test.js` | 45 passed |
| `node --test test/api-documentation.test.js` in the clean release snapshot | 24 passed; release docs cover 642 operations and exclude deferred pricing fields |
| `VERIFY_AUTHORIZED_RDS_ROLLBACK=true node scripts/verify-po-correction-rds.mjs` | Seven workflow checks passed; one captured provider call; zero real emails; fixtures, approvals and switches rolled back |
| `node scripts/verify-po-correction-ui.mjs <candidate/public URL>` | Both desktop 1440 px and mobile 390 px passed on candidate and public release. Source/submit were intercepted: validates deployed UI contract, not an actual live customer send |
| TypeScript and production build | Passed, including all 70 generated pages |
| Candidate and public authenticated readiness checks | Health, normal password login, configured supplier settings, fresh sync visibility, reply sources and supplier/outbound pages passed |
| Read-only latency smoke | Twelve sequential requests returned HTTP 200; median 252 ms, p95 752 ms. This is not a representative load test |

Initial verifier failures were not counted as passes. The database fixture first ticked the Sales checklist instead of the missing-information checklist, then attempted approval by the person who refreshed the template. The existing gates correctly rejected both. The browser harness initially used an exact label that excluded its required marker, then an incorrect nested error response; both harness contracts were corrected. No product approval/checklist gate was weakened.

## Release and files

- Runtime source `a3de671`, deployment `dpl_Ajm3DiLkwgqj9oVEZRd8LmNydzdU`, candidate `https://mehta-controldesk-kn1c1e6mf-umang-ratanis-projects.vercel.app`.
- Candidate passed before promotion; public URL: `https://mehta-controldesk.vercel.app`. Later QA/report commits change verification/documentation only.
- Backend: `src/modules/outbound/po-correction.js`, `reply-content.js`, `reply-service.js`, `outbound-controller.js`.
- UI: `apps/web/features/outbound/reply-drafts.tsx`.
- Tests/verification: `test/po-correction-reply.test.js`, `scripts/verify-po-correction-rds.mjs`, `scripts/verify-po-correction-ui.mjs`.
- Documentation: `docs/api/coverage.json`, `index.html`, `openapi.json`, this report and `docs/client-plan-implementation.md`.
- **No migration was added/applied for this feature.** Existing local migration 0090 and the related customer-discount changes remain uncommitted/unreleased.

Manual check: open Outbound Drafts, Prepare reply, choose Sales and a customer-PO request linked to an existing order, choose Reviewed response and Request corrected customer PO, enter a reason and Generate draft. Review the saved comparison and original thread; complete the existing message checklist/workflow requirements. A different permitted person approves and sends. Revising the PO invalidates the comparison; Refresh source checks rebuilds it and requires approval again. A request without a valid current approved quote or actual differences must be refused.

## Outstanding release blockers

- The fresh full backup did not produce a usable archive within the unchanged ten-minute window. Only that owned `pg_dump` was stopped; no schema upgrade was applied and no guard was relaxed. Migration 0090/customer discount ceilings remain pending. Existing pricing and commercial defaults were preserved.
- **Make integration/testing is now explicitly deferred by the user.** After the pending old-connection authorization could not be completed, the user chose to integrate a new Make connection first and test afterward. Stop pursuing that old credential request; do not activate the old flow or change its stored secrets. When the new integration is ready, validate every branch, company routing, CRM delivery, drafts, PDF attachments, approval and duplicate-safe real email delivery. Available tools could not save the earlier stored secret and automatic approval review blocked its browser launch; no plaintext-key workaround, credential revival or authentication weakening was attempted. Real automation delivery is not accepted as working by this release.
- Full backup restoration, representative load testing, exhaustive role-by-role client acceptance and remaining reference-sheet/bank-email/live automation acceptance are not completed by these scoped tests. Tally two-way writes remain excluded by the earlier agreed scope. Current integration is retained; transfer to Prem Sir's workspace was explicitly skipped.
- C: filled completely during the work. Two unused caches were preserved on D: and every file hash checked (69 PostgreSQL-tool files and 3,785 PDF-analysis dependency files); original paths now have junctions. Tally data, backups and active connector binaries were untouched. C: still has only about 0.28 GB free, so machine capacity remains an operational risk.
- AWS denied `rds:DescribeDBInstances` and `cloudwatch:GetMetricStatistics`; infrastructure capacity/cause cannot be certified. A broad voucher-GST lookup timed out; a bounded current-voucher sample succeeded. Browser-request login probes timed out while the normal HTTP login succeeded in 632 ms; public health and final reads were healthy. These failures do not establish a single root cause and were not hidden as passes.

Private keys, account passwords, raw customer exports and authentication cookies stay outside Git. No real email was sent during this release pass. The earlier seven-day exception for eight exact labelled test accounts remains active until 19 December 10:10 am IST; real-staff MFA, passwords and role grants are unchanged.
