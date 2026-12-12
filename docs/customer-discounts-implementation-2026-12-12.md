# Customer discounts — implementation and verification, 12 December 2026

## Status and requirement

Implemented and tested locally. The user subsequently requested commit and deployment. Focused commits were pushed to main and the production code was deployed; the production artifact deliberately excludes pending migration 0090. Deployment verification is recorded below. Migration 0090 remains unapplied under the user's explicitly reconfirmed ten-minute verified-backup limit. A read-only RDS compatibility check confirmed that the column is absent and that the legacy gate SQL works on the older schema. No customer limits, category thresholds, commercial policies, automation switches or production business records were changed.

The supplied Email Automation Flow v0.8, pages 5, 6 and 11, requires an admin-set `max_discount`, three derived favorite categories, ceiling checks on revisions and before sending, and no invented units, base-price rules or exceptions. The existing client plan also requires exclusive, dated, quantity-specific customer contracts and no list-price/discount disclosure in customer quotation PDFs.

The ceiling is a maximum permitted reduction, not a discount automatically awarded. The existing code's automatic application of the entire ceiling was removed. This implementation offers percentage against the gross item price from a confirmed level's approved dated list and quantity tier as an explicit configuration choice. It is not selected or saved by default. Other units and item-specific exemptions remain unsupported until the client defines them; none are inferred.

## Behavior by customer type

| Type or strategy | Behavior once company discount rules are configured |
| --- | --- |
| New | Requires its own admin-set ceiling, category policy and approved reference level before quoting. Applying customer pricing starts at zero discount; staff enter the agreed amount. |
| Medium discount | Can use the explicitly selected customer-discount, fixed price-level or manual-review strategy. The total effective reduction must stay within this customer's ceiling. |
| Dealer network | Uses its explicitly configured source and the same customer-specific ceiling validation. No dealer percentage is assumed. |
| Rate contract | Preserves the exact exclusive customer/item/quantity/date agreement. No extra discount is accepted. A contract already exceeding the configured ceiling is held for review; it is neither changed nor automatically exempted. |
| Manual review | Requires an approved reference level when ceilings apply. Checks the actual net price after any visible percentage, preventing a lowered base price from disguising an excessive reduction. |
| Unclassified or missing setup | Holds the quotation when company discount rules apply. Missing maximum, unit, basis, category rules or reference is not treated as zero or unlimited. |

For fixed price levels, reductions already embedded in the net rate count toward the ceiling even when the visible discount is zero. All calculations use the existing exact rational decimal functions and six-decimal unit-price precision. Zero is a valid configured ceiling; NULL means unconfigured. One hundred percent is handled exactly, while the existing margin/cost/approval gates still apply separately. This is not an upper selling-price ceiling.

Legacy pricing remains unchanged where neither company discount rules nor a customer ceiling have been configured. Enabling company rules is an explicit commercial rollout: configure the affected customers before expecting quotations to pass. Existing issued documents are not repriced.

## Safeguards and reuse

| Already existed and reused | Added or corrected, and why |
| --- | --- |
| Customer controls, existing customer IDs, version checks and audit log | The previously prepared nullable `max_discount` field in pending migration 0090 remains the only added business column. The existing model lacked a persisted per-customer ceiling. No second customer or control table was created. |
| Company commercial-policy JSON | Explicit supported unit/basis and three validated category ranges. Categories are derived on read, not stored in a duplicate `customer_category` column. |
| Four pricing classes, four approved reference levels, list validity/quantity tiers and contracts | Unified cap enforcement for every configured strategy, including embedded net-rate reductions. Existing price-level fingerprints remain stable outside the opt-in discount flow. |
| Quotation save, revision, approval, send and document-source gates | Revalidate current ceilings and source bindings, including older managed drafts. No email pipeline or send permission was replaced. |
| Legacy quotation APIs | Protected historical quotes must use the current managed workflow for edits, sent/accepted transitions or order conversion once ceilings apply. History stays readable. This prevents a legacy API bypass. |
| Customer merge preview and approval fingerprint | Different ceilings block a merge until reviewed; no larger ceiling is silently inherited. Numerically equivalent limits compare equally. |
| Customer 360 and existing pricing preview UI | Owner/Admin ceiling and policy controls, saved category display, reference selection, exact string submission and read-only staff controls. Manual-review application clears stale net-price bindings. |
| Existing refresh and optimistic version mechanisms | Preserve unsaved customer/company edits during asynchronous refresh. Successful saves adopt the returned version immediately. An explicit discard/reload action restores saved values. Scope switching cannot save an old company's policy into a newly selected company. |

Only Owner/Admin can change ceilings, discount ranges or their pricing references, in addition to existing permission checks. Non-admin classification/history edits preserve the configured pricing rules. New discount rules must reference confirmed, undeleted levels. No new permission, endpoint, table, database enum or sender was introduced. Tally and Make were not modified.

## Manual acceptance steps after the guarded migration

1. Obtain a complete verified backup that passes the existing ten-minute gate and apply the existing migration 0090 through the guarded runner. This step is still pending; no shorter/filtered backup or freshness override is accepted.
2. In Customer 360 → Pricing & classification, select the intended company. Confirm the unit and price-basis choice with the client. Owner confirms the source levels; Owner/Admin selects each configured class's reference and defines all three ranges. No thresholds are provided automatically.
3. Set each affected customer's ceiling with a reason. Verify the saved maximum/category. Refresh while editing another value: unsaved text must remain. Use the explicit discard/reload action to abandon edits.
4. Exercise New, Medium Discount, Dealer Network and Rate Contract customers. Verify missing setup holds; correct prices within the ceiling pass; visible or embedded excessive discounts hold; contracts remain fixed and exclusive.
5. Save/revise a quotation, then lower its ceiling or change the approved reference. Approval/send must recheck and require current evidence. Repeat through legacy mutation routes; configured customers must be directed to the managed workflow.
6. Check Owner/Admin edits and other staff's read-only controls; attempt a merge with different ceilings. Inspect existing audit history. Verify customer-facing PDFs continue to show the correct net selling prices without list-price/discount details.

An illustration only, never a saved commercial setting: a 100 reference price and 20% ceiling permit a net price of 80 or higher. They do not automatically award 20%; a staff-agreed 5% can remain 5%. A fixed rate already below 80 is held for correction rather than silently changed.

## Verification

- `node --test test/customer-discount.test.js test/customer-price-patch.test.js test/customer-commercial.test.js test/customer-merge-preview.test.js test/quotation-source-policies.test.js test/customer-management-domain.test.js test/customer-independent-review.test.js` — **68 passed**. Covers all pricing classes, missing setup, 0/100 and six-decimal boundaries, embedded/manual reductions, stale sources, fixed contracts, role denial, confirmed references, merges and UI patch behavior.
- `node --test test/api-documentation.test.js` — **24 passed**. OpenAPI/Postman regenerated and reproducible; 644 operations, zero shadow routes; credentials remain blank and write guards remain enabled. Source fingerprint review was updated for the actual quotation validation change, without changing the existing request shape.
- `node scripts/verify-customer-management-ui.mjs --existing-server --discounts --output <private-evidence-folder>` — **18 browser fixture checks passed** on the compiled UI. Includes explicit setup with no defaults, exact ceiling/category display, delayed-refresh preservation, discard/reload, Admin and six other staff role views, plus existing customer flows and desktop/mobile layout. All API responses were intercepted; this is not database persistence or live delivery proof.
- Next production verification build with webpack — **passed**, TypeScript and all 71 pages. `tsc --noEmit --incremental false`, `node scripts/lint.mjs`, `git diff --check`, and API documentation staleness checks passed.
- Existing RDS read-only compatibility probe — **passed**; legacy gate SQL compiled, zero business writes, zero migrations, discount column absent.
- An expanded run included `test/customer-restriction-review.test.js`, which refused the existing RDS target under the ordinary local-only test guard. That case was blocked, not counted as passed, and the guard was not overridden.
- Earlier browser runs found and reproduced the lost-edit refresh race, which was corrected and retested with delayed responses. Two initial selector failures were test-label mismatches. Role-reload testing reproduced a React hydration mismatch when the session became ready before the authenticated Suspense boundary hydrated. The shell now retains its server loading view until mounted. Two complete reruns passed all 18 checks with zero page errors or unexpected API calls.

## Files and remaining limits

Runtime: `src/modules/customers/{commercial,domain,service,merge}.js`, `src/modules/operations/{operations-controller,operations-repository,operations-service}.js`, `src/modules/pricing/levels.js`, `src/quotation-workflow.js`, and the existing legacy routes in `src/app.js`.

UI: `apps/web/components/shell/app-shell.tsx` and `apps/web/features/customers/{management,commercial-context}.tsx`, `management-api.ts` and `discount-policy-fields.tsx`. Tests/tools: `test/customer-discount.test.js`, `test/customer-price-patch.test.js`, `test/customer-merge-preview.test.js`, `scripts/verify-customer-management-ui.mjs`, reviewed API contracts and generated `docs/api` artifacts. Existing migration/tool: `0090_customer_discount_ceiling.sql` and `scripts/migrate-customer-discount-ceiling.mjs`.

No new migration was created in this turn; the pre-existing additive migration remains required and unapplied. Full database-backed persistence, concurrent live approval/send checks and production activation are not certified. The client still needs to approve actual units/basis, category thresholds and any item-specific exceptions. Source build artifacts and fictional test payloads do not establish those commercial decisions.

## Release verification ? 12 December 2026

The user authorised commit, push and deployment after the local implementation report. Six focused commits (`4cee217`, `d4d5259`, `312b88f`, `d866318`, `0b75a49`, `d90b482`) were pushed to main. Deployment source revision: `d90b4828eefaa492c7cf6e92e2ed9d586575b8a4`. This release note is a subsequent documentation-only commit; it does not change the deployed runtime.

Production deployment `dpl_5zXxCiTr6Rwu6A9ZdAJBTqLcjLHJ` was built, checked as a candidate, then promoted to https://mehta-controldesk.vercel.app. Vercel inspection confirmed the public domain resolves to that Ready deployment. The packaged source matched the committed runtime files. Migration 0090 was deliberately omitted from the artifact, while the read-only release-schema preflight confirmed all 89 bundled migrations matched the database checksums, with no pending or unknown bundled migrations. Deployment inputs contained no private files, environment files or migration 0090. No migration guard was disabled.

The final combined regression command passed 92 tests (68 business/UI-patch checks plus 24 API-documentation checks). Two earlier compiled browser fixture runs each passed 18 checks with no errors. The cloud container production build passed. Candidate and public release smoke tests each passed ten checks: health, anonymous access denial, normal labelled Owner login, authenticated profile read, customer detail, existing controls on the older schema, commercial context on the older schema, CSRF denial, profile UI and customer pricing UI. No browser page errors or business-record writes occurred. A further database-enforced read-only probe confirmed migration 0090 remains absent and the legacy gate SQL compiles.

This is a deployment of the backward-compatible code, not activation or live end-to-end certification of customer discounts. Persisting customer ceilings and full discount approval/send acceptance remain pending a complete verified backup satisfying the unchanged ten-minute limit, migration 0090, and approved commercial configuration. Make and the connector were not changed by this release. Private screenshots, manifests and smoke-test reports remain in ignored `.vercel/acceptance` files.
