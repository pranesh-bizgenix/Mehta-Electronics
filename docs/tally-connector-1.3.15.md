# Windows connector 1.3.15

## Change

A retained upload can outlive a connector re-pairing. Its old sync-job reference
then belongs to the revoked connector, and the CRM correctly rejects it with
HTTP 404, `Sync job is unavailable.` Previously the reader kept retrying that
unusable reference.

For that exact response, the reader now retries chunk-start once without the old
job hint. It retains the same package/sync ID, company, native GUID, dates,
collection metadata and read-request references. The existing server validates
the new connector's ownership and either resumes its matching upload session or
creates a job for it. The returned job is retained for later queue retries.

HTTP 401/403 and unrelated 404 responses retain their existing behavior. No
cross-company lookup, authorization exception, source re-read, checkpoint advance
or Tally write is introduced. Completion still requires server status `stored`.

## Verification and installation

`powershell -File scripts/verify-connector-upload-recovery.ps1` runs the actual
upload client with an in-process HTTP handler. It verifies stale-job recovery,
immutable package scope, one chunk append/finalize and refusal to recover other
forbidden/not-found cases. It uses no real credentials, sockets or installed
profile files.

On the current workstation, the reader service was updated with hash verification
and its old files backed up. Only `new-mehta-data-2027` was touched. The pairing,
queue and checkpoints were preserved, and Tally remained open.

The matching self-contained setup and bundled service are available at
`D:\Mehta-ControlDesk-Tools\TallyConnector-1.3.15\TallyConnector.Setup.exe`.
The desktop shortcut is `Mehta Tally Connector 1.3.15.lnk`. Installing the older
1.3.14 setup would reinstall the earlier service; use the matching 1.3.15 package
for subsequent installations. A running heartbeat is not proof that a full
import has completed; verify the exact connector's stored upload in Sync monitor.
