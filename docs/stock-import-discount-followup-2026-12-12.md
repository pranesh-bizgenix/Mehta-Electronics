# Stock, Tally import and discount upgrade follow-up — 12 December 2026

This follow-up covers the three remaining items requested by the user. It does not certify the entire CRM.

## Fix released

The migration runner previously issued `ALTER TABLE mehta_schema_migrations ADD COLUMN IF NOT EXISTS checksum text` on every cold start, including fully current installations. A live online backup held a compatible read lock, but the unnecessary ALTER requested an exclusive lock and queued subsequent initializations behind its advisory lock.

Current installations now validate all migration names and checksums and return without CREATE, ALTER or UPDATE. Pending migrations still require the same verified backup. Changed checksums and unknown migrations still fail. The actual existing RDS database accepted all 89 deployed migrations in a PostgreSQL-enforced read-only transaction; no migration was applied.

Runtime commit `77ed6ba` is live in deployment `dpl_3qF9v6BN1o8ZxeF2v1V4PA87gSyd`. Eight candidate and eight public readiness checks passed. A mistakenly packaged candidate containing pending local work was removed before promotion or acceptance requests; the promoted candidate uses the isolated verified runtime and excludes migration 0090 and pending pricing code.

## Stock/receipt acceptance

The original receipt failure was PostgreSQL statement timeout `57014` inside the derived Tally cache trigger. Bounded standard maintenance of the existing name GIN index completed and was audited. Financial/public GIN cleanup attempts timed out; no index was dropped or rebuilt and no source row or schema was changed.

Two five-minute receipt retries did not complete; both independent rollback checks passed. These are incomplete workflow runs, not passing receipt acceptance. The final isolated retry allows fifteen minutes for the many service/transaction round trips while retaining each existing 30-second SQL limit, five-second lock limit and two-minute abandoned-transaction limit. Phase output was added so fixture setup can be distinguished from GRN and reconciliation checks. Its result will be recorded below after completion.

## Tally import

The repaired reader remains active. At the final check the current upload session was still indexing, with all 5,279 ledgers and 3,250 stock records checkpointed; its last committed progress was 17:06 IST. Progress had advanced from 1,500 stock records, so it was not a completed or entirely stalled import. The earlier successful import remains separate evidence. No completion timestamp, source quantity or checkpoint was advanced manually. Tally was not restarted, the connector was not re-paired again, and unrelated profiles were not changed.

## Discount upgrade and backup constraint

The existing migration 0090 and discount code remain local and excluded from production. Eighteen pricing/discount tests and frontend TypeScript checking passed. These checks do not substitute for applying the schema and testing database persistence and quotation approval against it. Existing customer ceilings, category thresholds and commercial policies were not populated with invented values.

The first complete custom backup was stopped at approximately 9 minutes 50 seconds before the user's ten-minute freshness limit. An existing four-worker synchronized full-backup tool was then adapted to an absolute D: backup folder and to bounded backup-only mode. It retains all directory members and still verifies the full archive and original snapshot age; no filtering or target override was introduced. The parallel attempt was stopped after approximately 4 minutes 30 seconds because measured copying progress could not finish the whole database inside the remaining window. Neither attempt produced a verified backup receipt or authorized a migration. Completed historical backups were retained.

The backup runner now checks capacity on the selected backup drive and passes that directory into the unchanged migration gate. CLI regression checks cover rejected roots/relative destinations/target overrides and dry-run modes. The current AWS identity `dev-ahana` was denied `rds:DescribeDBInstances` and `cloudwatch:GetMetricStatistics` for CPU, free memory, free storage and disk queue. No IAM policy or infrastructure setting was changed. Database activity showed I/O waits. Storage, CPU and I/O capacity need administrator inspection rather than an unsupported claim about the exact infrastructure cause.

The user explicitly reconfirmed: “Keep the 10-minute limit; leave the discount migration pending.” No longer backup window or migration is authorized. Automatic approval review blocked deleting the incomplete parallel working directory despite an exact-path check; it was retained. No alternate deletion method was attempted. Completed archives were retained.

## Validation and files

- 53 stock availability, booking access/domain, stock presentation and customer pricing/discount checks passed.
- 12 backup archive, CLI, database-tool restriction and migration-backup checks passed.
- One migration-protocol regression passed; the unchanged whole database-dependent suite was not represented as passing.
- Frontend TypeScript and full syntax lint passed.
- Candidate/public readiness: eight checks each passed.
- Database-enforced read-only migration verification: 89 checksums current, zero migrations applied.

Runtime: `src/migrations.js`. Tests/tools: `test/migration-backup.test.js`, `scripts/backup-migrate-wsl.mjs`, `test/backup-cli.test.js`, `scripts/verify-stock-booking-rds.mjs`, `test-support/stock-booking-verification.js`. No new migration or business field was added by this follow-up; pre-existing migration 0090 remains pending. Private diagnostic/backup artifacts and credentials are excluded from Git.

Commits: `77ed6ba` startup locks; `2366d58` backup drive and bounded mode; `0ce5ace` acceptance-test phase reporting. Tool/test-only changes do not alter the deployed runtime.

## Final receipt result

The isolated retry ended after 902 seconds at its fifteen-minute overall bound. One real database workflow assertion passed: the posted accepted receipt blocks availability until inspected and reconciled, and rejected quantities are excluded. The run created/approved the supplier order, posted the GRN and reached the retained Tally movement reconciliation phase. It did not finish reconciliation or subsequent stock-recheck assertions before the overall timeout. No new per-statement timeout appeared in this retry, but the original load-sensitive cache timeout is not certified resolved. Independent verification confirmed rollback. Full receipt/stock acceptance remains open; no additional source or business changes were left by the test.
