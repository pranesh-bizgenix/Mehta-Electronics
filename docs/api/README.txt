MEHTA CONTROLDESK — BACKEND API DOCUMENTATION
===========================================

START HERE
Open docs/api/index.html directly in your browser. It is an offline, searchable
reference; no server, extra port, database or external UI library is needed.
Filter by module, method or authentication and expand an endpoint to see its
permission, source location, parameters, request schema/example and responses.
It does not send requests and does not change the CRM.

DELIVERABLES
- openapi.json: validated OpenAPI 3.0.3 specification, importable into standard
  OpenAPI tooling. Local and live server URLs are listed explicitly.
- Mehta-ControlDesk.postman_collection.json: Postman Collection v2.1 (display name: mehta control), grouped
  by functional area, including compatibility aliases and machine endpoints.
- Mehta-ControlDesk.postman_environment.json: blank credentials/IDs, local
  baseUrl and write flags OFF. Keep your configured environment private.
- route-inventory.json: every effective method/path, source and contract level.
- coverage.json: exact discovery counts, schema coverage and limitations.

POSTMAN SETUP
1. Import the collection JSON and environment JSON. Select the environment.
2. Set baseUrl to your existing CRM server, for example:
     https://mehta-controldesk.vercel.app
   The default is the existing local listener http://127.0.0.1:3000.
   This does not select, create, connect to or migrate a database.
3. Set loginEmail and loginPassword privately for an authorised account.
4. Send Authentication -> POST /api/auth/login. The normal response script
   stores csrfToken; Postman's cookie jar retains the HttpOnly crm_session.
   GET /api/auth/me refreshes the CSRF variable when returned by the server.
5. If MFA is required, enter the current code in mfaCode and use
   POST /api/v1/auth/verify-otp. Recovery-code use can be entered manually
   according to that endpoint's schema. No MFA setting is changed or bypassed.
6. Staff write requests include x-csrf-token. Roles, company/record ownership,
   maker-checker, approval limits, commercial policies, current versions and
   required reasons are still enforced by the existing backend.
7. Read requests can be selected individually. Write requests are skipped
   until allowWrites=true. Sending, approval/issuance, automation and Tally
   actions conservatively also require allowExternalActions=true. Return both
   flags to false after an intentional test. These are collection safeguards,
   not application permission changes. Use a current Postman runtime with
   pm.execution.skipRequest; unsupported runtimes redirect a blocked request
   to the reserved writes-disabled.invalid host and raise an error.
8. Replace record/parent IDs, companyId, versions and all REPLACE_ME values.
   Required query fields are enabled; observed optional fields are disabled.
   Set deliberate Idempotency-Key values; reuse only for the same retry.
   Examples are editing templates: enum/default values are from validators,
   but placeholders, old sample dates and empty arrays are NOT guaranteed to
   satisfy the business workflow. No example is claimed to be a saved record.
   Examples include required fields and explicit defaults, not every optional
   field. This intentionally avoids contact-clearing arrays, optional pricing
   bindings and approval acknowledgements. Add optional fields deliberately
   using the schema. Observed-only partial contracts still show observed keys.
9. Use Save Response/Send and Download for PDF, CSV, XLSX or other binary
   responses. Never parse a PDF as JSON. Complete workflow gates first.
10. POST /api/auth/logout removes the session and clears the CSRF variable.

AUTOMATION AND CONNECTOR AUTHENTICATION
- The seven /api/v1/automation service-dispatch endpoints use automationToken
  as a scoped bearer credential plus the required companyId. Their scopes are
  recorded per operation. Service tokens cannot access staff or connector APIs.
- Existing department payload contracts are reused for Sales, Operations,
  Accounts and Customer Support. No Make scenario or intake route is edited.
- Connector requests use connectorAccessToken, separate from staff sessions
  and automation credentials. Pair/refresh are credential-establishment
  handshakes. Existing legacy x-gi-token + x-gi-org authentication is documented
  as an alternative; configure those headers manually only if it is approved.
- Seven read-only email-automation APIs exist only when
  EMAIL_AUTOMATION_ENABLED=true. Documentation captures both flag states in
  memory. It does NOT enable the feature; flag OFF still means route 404.

CONTRACT ACCURACY AND LIMITS
Endpoint coverage is complete for the route composition captured from source,
not a certification of deployed functionality or a claim that every DTO has
already been fully typed. See coverage.json rather than guessing completeness.

Request contract levels:
  validator-derived       Actual layered-controller body schema.
  schema-derived          Static route-level schema expression.
  service-validator-derived
                          Bounded static inspection of root-body validators
                          in the called service/helper. Conditional alternatives
                          are shown explicitly; additional business checks apply.
  existing-openapi-contract
                          Existing departmental intake request/receipt contract.
  reviewed-auth-contract  Login email/password shape checked against source.
  reviewed-core-contract  Manually reviewed canonical fields for customer,
                          quotation, sales-order and original-file operations.
                          Conditional rules and opaque pricing bindings remain
                          service-owned; this is not a replacement validator.
  observed-fields-only    Field names seen in code; types/requiredness unknown.
  unspecified             No complete schema could be recovered safely.
  not-applicable          Read method; no generated JSON request body.

Observed query fields do not prove that a field is optional in every service
state. Only schema-derived query requiredness is authoritative in this pack.
Path IDs without an explicit parameter schema remain strings; UUID/integer
formats are not guessed. Additional validation and permission checks may occur
inside a handler/service beyond its declared route permission.

Response DTOs without a complete existing schema are deliberately unconstrained
and labelled unspecified. File routes expose a detected media type; this is
not proof that every conditional export format is documented. A default error
response lists possible status meanings, not statuses guaranteed on every route.
Connector errors retain their existing separate protocol.

Fifteen core write operations also document their reviewed 200/201 success
status and {data: ...} envelope. This does not claim all nested response DTOs
are fully typed. Notes distinguish create/update requiredness, full contact
replacement versus omission, staged approval identifiers, stock/credit review,
quotation SEND status versus actual email delivery, and JSON/base64 uploads.

Reviewed contracts are in scripts/api-docs/reviewed-contracts.mjs. Its six
source-file fingerprints intentionally fail generation after those service or
shared-validation files change. Review affected contracts before updating a
fingerprint; never automatically copy new hashes just to silence the check.

Dynamic file/photo responses use */* with a binary schema where the handler
chooses the actual content type at runtime. Do not treat those responses as JSON.

The 11 registered /tally/* legacy aliases are not forwarded to the backend by
the current combined server. They are deprecated in this reference and skipped
by the collection; use their documented /api/tally/* equivalents. Counts in
coverage.json distinguish all 630 registered operations from the 619 /api/*
operations forwarded by the current listener (including flag-dependent routes).

Declared routes, compatibility aliases, feature flags and machine handlers are
included. Static UI assets, framework internals and non-API page routes are not
business API operations. Owner-only audit restrictions and all dynamic business
checks remain enforced by the code, not overridden by this collection.

MAINTENANCE
Requires the normal npm development dependencies and Node 22.15+ / Node 24.
The CRM's existing runtime requirements are not changed by this docs tool.

  npm run api:docs          Regenerate all six generated artifacts.
  npm run api:docs:check    Validate OpenAPI and fail if artifacts are stale.
  npm run test:api-docs     Offline schema, coverage and safety regressions.

The generator discovers routes in an isolated child process. In-memory hooks
capture schema descriptors and stop createApp immediately after registration.
They never modify production source files, execute endpoint handlers, call
modules.ready, query a database, start schedulers or send network/email traffic.
Both email feature states are simulated only inside that process. The parent
process's app-module cache is untouched. Source fingerprints detect drift;
generation timestamps are omitted so identical source produces identical files.

Read-only generation does not prove any business workflow has passed QA. Do not
run an entire collection against production: choose intentional, authorised
requests with suitable records. Never export/share a configured environment
containing passwords, MFA codes, session values or bearer credentials.

STANDARDS / VALIDATION SOURCES
OpenAPI validation: @apidevtools/swagger-parser, external reference resolution OFF.
Postman Collection schema (vendored for offline validation, unchanged):
https://schema.getpostman.com/json/collection/v2.1.0/collection.json
Request skipping:
https://learning.postman.com/docs/tests-and-scripts/write-scripts/postman-sandbox-reference/pm-execution/

No API, database schema, permission, role, MFA, automation switch, connector or
business configuration was changed for this documentation task.
