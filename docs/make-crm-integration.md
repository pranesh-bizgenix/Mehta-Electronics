# New Make integration with the existing CRM

The user will connect a new Make integration before joint live testing. The old authorization request is no longer being pursued. This is a concrete setup contract for the **existing** CRM, not another scenario or a claim that the new automation has passed.

Use [the mapping manifest](make-crm-integration.json), [OpenAPI](api/openapi.json) and [the existing Postman collection](api/Mehta-ControlDesk.postman_collection.json). Payload field names, null handling, enums and examples come from those generated contracts and the existing department validators; do not create a competing schema from this guide.

## One message through the system

1. Receive the original email and attachments. Reuse the existing original-email storage/archive stage before calling a department intake. A CRM email-message UUID is different from a Gmail/provider message ID: preserve both, plus the original receiving mailbox, RFC Message-ID, References/In-Reply-To, received time and immutable attachment references. The department endpoints do not replace that prerequisite storage stage.
2. Classify the message into Sales, Operations, Accounts or Customer Support. Preserve the original source; missing information stays missing and goes to review. Bank/excluded addresses do not receive acknowledgement or reply mail, and an email payment claim does not confirm a receipt or reduce a balance.
3. Deliver to the department's existing machine endpoint, using exactly one `companyId` query parameter and a private service token scoped to that company and operation. Use the current company from the manifest; do not keep an archived company ID in one branch, URL, body or retry record.
4. Use the exact idempotency identity in the manifest/validator. New receipt is normally HTTP 201; an identical replay is HTTP 200 with its existing record. A changed body under the same key is a conflict requiring review, not an instruction to generate a new random key. A stored `NEEDS_REVIEW` record is still a successful handoff, not a lost delivery.
5. Retain the CRM intake ID and its source link. CRM staff resolve customer/item matches, price/credit/approval requirements and department work through the existing screens. Intake capture alone must not accept an order, reserve stock, issue an invoice or confirm a payment.
6. Follow the **single initial-reply owner** below. Do not add a second sender because Make is off or a CRM draft is waiting. For automated Operations answers, use the existing facts endpoint and respect `requiresReview` and its reasons; do not invent stock, delivery or procurement commitments.
7. If Make generates text for CRM review, use the existing reply-proposal endpoint and original CRM email UUID. The staff rough-text/OpenAI flow, Outbound Drafts, manual supporting PDFs, source-generated document PDFs and department permissions already exist. Preparing a draft does not send it. New business document emails and staff follow-ups use human review/approval/send through the existing outbound pipeline.
8. Keep sending bound to the original mailbox, verified recipient and original thread. Use the existing sending pipeline's persisted receipt/idempotency behavior. Never automatically resend an uncertain delivery or both dispatch the same invoice copy from Make and create a competing CRM copy.
9. Retry temporary failures with backoff and `Retry-After`, keeping the exact saved endpoint, company, payload and key. Do not blind-retry authentication, company-scope or validation failures. Store retry state without exposing API keys or customer documents in public scenario configuration/logs.

## Initial reply ownership in the released CRM

| Branch | Existing owner and coordination rule |
| --- | --- |
| Sales | CRM owns the initial reply/draft. Do not add a competing Make acknowledgement. |
| Operations | Make owns the initial acknowledgement/automated answer. CRM may prepare a new staff-written follow-up. |
| Customer Support | Make owns the initial acknowledgement/automated answer. CRM may prepare a new staff-written follow-up. |
| Accounts existing-invoice-copy request | Make owns the existing-copy response. The legacy missing-action invoice request also follows this ownership; inspect the existing explicit copy-action constants before mapping a new subtype. |
| Other Accounts requests | CRM initial reply/draft and normal financial review apply. |

This table is enforced by `src/modules/outbound/delivery-ownership.js`; ownership does not change merely because a scenario is inactive. If the new scenario needs a different ownership policy, change and verify both sides together before activation. It must not silently send every acknowledgement while the CRM retains the same ownership.

Document correspondence reuses existing source-linked drafts: approved quotation and separate supplier terms; sales-order confirmation; supplier RFQ/PO; packing/dispatch and issued invoice where applicable; invoice response; verified outstanding reminder; confirmed payment allocation; relevant support evidence. Generate only from valid existing source records. Supplier setup is now configured from Tally, but each document's completeness, permission, independent approval and version gates still apply. Customer PO correction is an exact comparison request, not an order acceptance; it needs an independent approver.

## Joint acceptance before switching the new integration on

For every actual branch/subtype in the new scenario, trace a controlled labelled email through original-source storage, classification, same-company intake, assignment, staff review, correct reply owner, draft/attachments, approval, single delivery in the original thread and retained provider receipt. Replay its unchanged event, simulate a temporary CRM failure, revise the source and test stale approval, check another department's denial, and verify bank exclusions and uncertain-send handling. Record actual message/intake/draft IDs privately and obtain client acceptance.

**Not yet accepted:** new Make connection/configuration, its module mappings and all real-email branches. Do not mark these working from CRM unit tests or captured-provider tests. The original flow stays unmodified/inactive unless separately authorized. The later new scenario URL/ID and its connection must be available before this joint verification can run.
