# Connector 1.3.17 — continue large imports without false failure backoff

The existing reader could poll an initial import for an hour, then treat normal pending indexing as a failed upload. Its accumulated failure count could postpone the next retry for hours. This release keeps the existing package, queue, authenticated endpoints and database checkpoints, and returns control to the existing worker between bounded polling periods.

## Behaviour

- Poll existing finalization status for up to five minutes per worker cycle. An unfinished indexing response schedules the retained package for the existing one-minute cadence.
- Preserve package/sync/job identity, source XML, voucher checkpoint, scope and attempt history. Pending indexing adds no failed attempt and never marks an upload successful.
- Retain the refreshed connection configuration for the next heartbeat. Actual transport failures retain their existing backoff; their error message is no longer cleared merely because a cycle ends with a pending package.
- Last successful sync and voucher/history checkpoints advance only after the existing `stored` acknowledgement.
- Includes 1.3.16's safe empty-code handling. An active-import re-pair rejection keeps the existing pairing; it does not mean that existing connection failed.

`IndexingInProgressException` is an in-memory control result carrying the existing refreshed configuration. It adds no stored field, table, permission, status enum or HTTP route. `NextAttemptAt`, `LastError` and `AttemptCount` already existed.

## Verification and installation

`powershell -NoProfile -File scripts/verify-connector-upload-recovery.ps1` passed its captured transport groups: stale-job recovery, unchanged rejection boundaries and bounded indexing deferral. The pending case uses a zero-duration test budget, verifies no success acknowledgement or additional failed attempt, and retains the same source and checkpoint. No socket or installed profile is used by these tests.

Setup and bundled self-contained service published successfully as **1.3.17.0**. The installed reader retained its existing framework-dependent packaging. All **38 installed program files** matched SHA-256 release hashes. The installer backed up previous files, preserved pairing/configuration/state, and restarted only `BizgenixTallyConnector-new-mehta-data-2027`; Tally was not restarted. The live CRM subsequently reported connector version **1.3.17**, with the same active connector ID and an unfinished import.

- Setup: `D:\Mehta-ControlDesk-Tools\TallyConnector-1.3.17\TallyConnector.Setup.exe`
- Desktop shortcut: `C:\Users\aahan\Contacts\Desktop\Mehta Tally Connector 1.3.17.lnk`
- Program-file backup: `D:\Mehta-ControlDesk-Backups\Connector\1.3.17-20261210T090906`

An installed reader and a successful heartbeat do not certify complete indexing. The current source package still needs its final stored acknowledgement. No migration or commercial-setting change is part of this release.
