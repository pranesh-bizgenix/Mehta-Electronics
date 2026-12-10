# CRM workflow and document review — 9 December 2026

This report covers the local changes from the submitted workflow/PDF review. It is not a certificate that the entire CRM, Make scenario or imported data is accepted. Tally writes/two-way sync are excluded. Existing source records, commercial settings, approval gates and automation switches were preserved. Nothing in this change was committed, pushed, deployed or applied as a production database migration.

## Implemented and reused

| Area | Existing structure reused | Change |
| --- | --- | --- |
| Supporting email attachments | `email_drafts`, `outbound_draft_attachments`, existing audit/activity logs, row locks, transactions, content fingerprint and SMTP pipeline | Add a supporting PDF to an unsent draft; retain its exact bytes and checksum; invalidate approval; include it in the existing preview/download/send pipeline. No new table or column. |
| Supplier email history | Existing `outbound_document_contexts` source binding and `email_drafts` status | RFQ/PO detail shows its linked document emails and opens the correct Outbound Draft. The email is not copied into another store. |
| Supplier document review | Existing RFQ/PO detail, policy checks, status actions and PDF endpoints | Keep actions in the dialog footer; order and label totals; preserve unbroken item/HSN/quantity/rate values; remove the unnecessary embedded column chooser. |
| Existing external delivery confirmation | Existing `MARK_SENT` action | Preserve this feature under “Already sent outside ControlDesk?” and explain that it does not send mail. |
| Dialogs and PDF viewing | Shared Modal/Drawer and `PdfPreview` | Make the dialog body shrink/scroll independently of actions. Optional page-text extraction no longer hides a successfully rendered PDF. |
| Build memory | Existing Next build | Limit static-page build concurrency to two workers; no API/runtime permission change. |
| API documentation | Existing OpenAPI/Postman/reference generator | Document the new upload endpoint and its exact request fields. All other endpoint documentation remains generated from existing registration/validators. |

The one new API capability is `POST /api/v1/messages/drafts/:id/attachments`. There was an existing route for attaching generated CRM documents and another for previewing saved attachments, but no manual-upload operation. The new route reuses the existing store rather than introducing a second attachment module.

### Manual PDF behaviour

- UI: Outbound Drafts → open an unsent draft → **Attach a supporting PDF manually** → select the PDF → enter the reason → attach → review → approve → send.
- Maximum **2 MiB per manual upload**, eight total attachments and **16 MiB combined package**. The lower single-upload bound accommodates JSON/base64 on the hosted request path. Existing larger generated-document limits are unchanged.
- Server validates filename, canonical base64, size, PDF signature and end marker. This is structural validation, not malware scanning or proof that an uploaded commercial document is approved.
- The existing server permission/assignment check is enforced. An exact retry of the same filename/bytes is repeat safe under the existing draft row lock.
- A changed attachment package changes the content fingerprint, resets status to `DRAFT` and clears approval. Closed/sending drafts cannot receive uploads. The original acknowledgement remains unchanged.
- Supporting PDFs cannot substitute for a missing approved quotation, invoice or other required CRM document package. Existing source/recipient/approval/automation-ownership gates still run.
- Manual files can precede attaching approved CRM documents; the existing file remains once and the generated package is appended. Existing generated files cannot be overwritten by a duplicate filename.
- This increment supports PDF uploads only. Attachment removal/replacement and additional formats are not added; an incorrect package must not be approved/sent.

### Supplier RFQ and PO flow

Existing supplier document → independent business approval → prepare contextual email with its generated PDF → linked Outbound Draft → human review/approval/send → existing provider receipt and business-status update. RFQ and PO detail now displays that linked draft/status. A saved draft is explicitly distinguished from a sent email. Access restrictions are distinguished from an empty email history.

## Verification

All browser checks below used explicitly labelled in-memory sample data with API calls intercepted. They did not send mail, write RDS, activate Make or issue legal documents.

| Check | Result |
| --- | --- |
| Seven focused reply, permission, ownership, purchasing and PDF-response test files | **125 passed**, zero failures/skips. Includes nine new manual-attachment cases: validation, reapproval/retry, manual-only delivery, closed/stale/acknowledgement blocking, tamper blocking, department denial, no business-package bypass, adding CRM documents after an upload and count bounds. |
| Invoice, PO, quotation, SO, supplier terms, bulk-invoice and source-line test files | **53 passed**, zero failures/skips. Covers exact amounts, local/interstate GST, private-data exclusions, approvals, quantities, repeat protection and long-content pagination. |
| API documentation tests | **24 passed**, zero failures/skips. New endpoint schema, existing security distinctions, collection validation, reproducibility and offline desktop/mobile reference checked. |
| `scripts/verify-document-review-ui.mjs` | **8 browser check groups passed** at 1440/390px: footer/reason gating, source-linked emails, actual PDF canvas/text, byte-equal download, manual upload without sending, cancelled-document actions and RFQ source type/history. |
| `scripts/verify-bulk-order-invoices-ui.mjs` | **8 browser checks passed**, including separate invoice results, repeat-submit protection and rendered/downloaded PDFs on desktop/mobile. |
| `scripts/verify-invoice-source-lines-ui.mjs` | **6 checks passed**. |
| `scripts/verify-internal-workflow-ui.mjs` | **14 browser checks passed** across Bank Reconciliation, GST Preparation, Warehouse, Delivery Schedules, Collections and Supplier Payments at desktop/mobile, including collection review and cheque form. The GST provider itself was not exercised or enabled. |
| File-only document samples and Python readers | PO local/interstate/net-rate/multipage, SO local/interstate/multipage and quotation normal/legacy/long cases passed. Ordinary quotations contain three pages; long specifications continue onto additional pages rather than clipping. |
| TypeScript, design-token check, syntax lint and whitespace check | Passed. |
| Next production-mode build | Passed with two workers, all 70 static pages generated. The Windows source path could not build directly after dependencies were preserved on D:; verification used a source snapshot in the existing D: build-cache workspace. No deployment resulted. |

Evidence is in ignored `verification-output/document-review-2026-12-09`, `verification-output/bulk-order-invoices`, `verification-output/crm-completion/internal-ui` and the existing PDF sample folders. Generated sample documents remain clearly fictional and were not imported into the CRM.

The broader browser verifier initially had stale Tally financial fixtures and ambiguous required-field selectors. Its fixture shape, completion wait and accessible-name selectors were corrected; no production data or application policy was altered to make it pass.

## Still missing or not accepted

The supplied documents are reference requirements, not authority to invent unresolved client rules. v0.8 differs from older requirement documents; the following items must remain explicit rather than silently adopting competing policies.

| Reference | Gap / remaining acceptance |
| --- | --- |
| v0.8 pp. 5–6, 11 | Exact per-customer `max_discount` and **favorite / too much favorite / too too much favorite** configuration, category ranges, price basis/units/exceptions and cap recheck through quote revision/send are not established by existing pricing classes. Do not replace approved pricing policies or invent thresholds. |
| v0.8 p. 7 | Full revised-PO/quotation-version journey and the exact dedicated price-mismatch correction-email action need implementation/acceptance beyond the existing comparison and generic manual reply. |
| v0.8 p. 12 | Existing customer-part mappings do not prove the requested item-number → reference-sheet name → confirmed database item workflow. Confirm the appropriate reference mapping, ambiguity handling and visible provenance before proceeding. |
| v0.8 p. 10 | Bank statement import/reconciliation screens exist. Daily bank-email attachment routing, verified allocation and responsible-person evidence across the live automation/CRM boundary remain unaccepted. An email payment claim must never reduce balances by itself. |
| v0.8 pp. 1–4 | Current four-mailbox schedule, checkpoint/S3 persistence, same-key CRM retry, subtype autofill, sender mailbox and each automatic/manual reply handoff need real-email acceptance. Make was neither inspected live nor activated in this increment. |
| v0.8 p. 3 | Exact warranty eligibility boundary, missing-evidence behaviour, approved automatic apology/product-response rules and subsequent replacement actions need confirmed policy and live acceptance. |
| v0.8 pp. 8–9 | Booking/waiting/receipt/reconciliation/dispatch code exists. Complete database and real-data stock → procurement → inspected receipt → recheck/reservation → partial dispatch → invoice/payment closure acceptance remains pending. |
| v0.8 p. 9 | The document assigns invoice generation/sending to Sales; existing financial access checks restrict relevant actions to Accounts/Owner. This review preserves those checks rather than silently changing financial authority. |
| Broader client plan | Supplier-specific automatic reading/linking, representative large imports/source reconciliation, whole-site role/device testing, load/restore checks and client handover still need separate evidence. Existing pages or sample tests do not constitute full acceptance. |

No new schema migration is required for these changes. Full standard database-fixture tests were not run against production RDS or bypassed. The new attachment transaction/query behaviour still requires authorized database acceptance and a controlled real-email test before production readiness can be claimed.

## Changed files

- Backend: `src/app.js`, `src/purchase-document-routes.js`, `src/modules/outbound/document-drafts.js`, `document-package.js`, `document-routes.js` and `outbound-service.js`.
- UI: `apps/web/app/(app)/messages/page.tsx`, `apps/web/features/outbound/manual-attachments.tsx`, `apps/web/features/purchasing/documents.tsx` and `documents.module.css`, `apps/web/components/ds/pdf-preview.tsx`, `apps/web/styles/components.css` and `apps/web/next.config.ts`.
- Verification: `test/outbound-documents.test.js`, `test/api-documentation.test.js`, new `scripts/verify-document-review-ui.mjs` and updated `scripts/verify-internal-workflow-ui.mjs`.
- Documentation: this report, `docs/client-plan-implementation.md` and regenerated OpenAPI/Postman/coverage/inventory/offline reference files under `docs/api`.

Final combined regression command used `node --test --test-concurrency=2 --test-reporter=dot` with the fifteen test files listed by the three groups above: exit 0, all 202 checks passed. The final `node scripts/generate-api-docs.mjs --check` passed after regenerating the current source metadata. Both changed-screen browser scripts were rerun successfully against the final compiled UI. No failed browser fixture run is counted as acceptance.

## Local environment limits

Low C: space and shared-memory pressure interfered with verification, including an eleven-worker build failure. Unused Playwright binaries (1,214 files, 1,474,477,934 bytes) and the inactive `.next-dev` generated cache (828 files, 1,097,051,778 bytes) were preserved on D: with SHA-256 verification and junctions at the original paths. No company data, database backup, Tally process or production configuration was deleted/changed. Windows pagefile growth consumed some recovered space; the local machine still needs capacity attention. The final two-worker verification build passed.

## 10 December follow-up

The document changes described above were committed, pushed and deployed with release `613a500`. See [10 December acceptance evidence](crm-acceptance-2026-12-10.md) for the subsequent 24-check captured document-mail RDS rollback verification, six live desktop/mobile connector/outbound/supplier-PO page checks, release smoke checks and outstanding real-email/business-configuration acceptance. The earlier local-only status describes 9 December, not the current release.
