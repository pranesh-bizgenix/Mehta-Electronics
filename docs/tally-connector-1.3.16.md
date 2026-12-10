# Windows setup 1.3.16

An empty Re-pair click on an already paired profile previously saved the form's
manual settings and then displayed a red connection failure. The service could
still be uploading normally, making that message misleading.

The setup now checks for a pairing code before writing settings. If a paired
profile has no new code, it reads the saved service status and explains that the
connection was not changed. A genuinely unpaired profile still requires a valid
code. Valid pairing, token protection, service installation and the 1.3.15 queued
upload recovery retain their existing behavior.

Form settings are now saved only with accepted pairing credentials. A rejected
or network-failed repair cannot change the saved CRM address/company settings.
The CRM also rejects replacing a pairing while its installation has a recent
running import, using the existing stalled-run timeout. Completion, a stale job
or explicit Owner revocation still permits recovery. The server serializes
pairing changes for the installation and preserves the unused code on rejection.
`scripts/verify-connector-pairing-rds.mjs` verifies these seven paths inside an
authorized rollback transaction; no fixture pairing remains afterward.

The setup and matching bundled service are built at
`D:\Mehta-ControlDesk-Tools\TallyConnector-1.3.16`. This build is separate from the
currently running 1.3.15 reader; building it does not restart an import. Do not
install or re-pair merely to refresh progress. Verify a completed import first.

Validation: the WinForms Release publish compiles this branch; the 1.3.15 upload
transport tests remain applicable to the unchanged recovery behavior. The new
blank-input interaction still needs a visible setup walkthrough before claiming
manual UI acceptance. No Tally data or CRM schema is changed by this fix.
