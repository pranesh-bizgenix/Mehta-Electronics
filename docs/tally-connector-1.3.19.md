# Connector recovery and protected-import messages: 1.3.18 / 1.3.19

The reader remained running when a fresh delivery encountered a PostgreSQL availability failure. Windows could establish a database TCP connection, but guarded SQL login timed out, and the deployed CRM also failed its health check. Database access later recovered without an infrastructure change. AWS denied inspection of the specific Sydney RDS instance; its underlying capacity/availability cause remains unverified.

## Changes

- Idempotent heartbeat/upload requests may retry temporary HTTP 408/429/502/503/504 failures up to twice. Pairing and refresh-token rotation are outside that retry loop. Longer `Retry-After` values defer the request rather than waiting in the short retry loop.
- A failed queued delivery caused by a temporary HTTP/network failure schedules its next attempt between one and five minutes, respecting a longer server-requested delay. Existing non-transient backoff, failure counts, diagnostics, source XML and checkpoints are retained. Only `stored` advances success and retires the package.
- Setup distinguishes the server's active-import pairing safeguard from a failed existing connection. A running preserved reader gets a green explanatory status; genuine permission/rejection errors remain red. Failure to read local service status gets a warning. This branch neither saves a pairing nor installs/restarts a service.
- Error classification supports the deployed legacy message as well as a structured `SYNC_IN_PROGRESS` code. Malformed/non-object error JSON retains its HTTP classification.
- Setup's build payload excludes nested Windows-runtime and published outputs. Operational builds use D: artifacts and separately published Setup/Service payloads to avoid unnecessary copies on C:.

Existing `AttemptCount`, `NextAttemptAt`, `LastError`, pairing, queue, services and HTTP endpoints are reused. No migration, stored field, permission, status enum, business rule or Tally write is added.

## Verification

- `scripts/verify-connector-upload-recovery.ps1`: six captured transport groups passed, covering immutable stale-job recovery, rejection boundaries, bounded indexing, temporary failure recovery, bounded failure/backoff/Retry-After, and protected pairing/malformed responses. No installed profile or network is used.
- `scripts/verify-connector-pairing-ui.ps1 -InstalledProfile new-mehta-data-2027 -OutputDirectory <absolute evidence path>`: five Windows form checks passed using captured pairing responses and read-only inspection of the already-running profile. The reader's process ID stayed unchanged. A real re-pair was not attempted. The initial harness constructor/build-path errors were corrected; these were harness errors, not passing product checks.
- Native 1.3.18 installation verified all 38 program-file hashes, backed up previous files, preserved pairing and queue/checkpoints, and restarted only the selected reader. Tally stayed open. Backup: `D:\Mehta-ControlDesk-Backups\Connector\1.3.18-20261210T111737`.
- The fresh 10 December capture completed at **5:03:38 pm IST** with 26 dataset receipts, 88 retained chunks, 5,279 ledgers, 15,490 items and no quarantines. Its `ALTER_ID` voucher delta correctly contained zero changes after alteration 607143. All **25,886 existing voucher identities** remained in the current directory. Native acknowledgement retired the package and updated successful-sync time without manual checkpoint advancement.

Successful recovery of this package does not certify future infrastructure availability or full CRM acceptance. Setup 1.3.19 contains the clearer protected-import message; installation/release results are recorded in the dated CRM acceptance report.
