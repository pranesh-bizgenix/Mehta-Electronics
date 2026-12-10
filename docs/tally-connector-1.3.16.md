# Windows setup 1.3.16

An empty Re-pair click on an already paired profile previously saved the form's
manual settings and then displayed a red connection failure. The service could
still be uploading normally, making that message misleading.

The setup now checks for a pairing code before writing settings. If a paired
profile has no new code, it reads the saved service status and explains that the
connection was not changed. A genuinely unpaired profile still requires a valid
code. Valid pairing, token protection, service installation and the 1.3.15 queued
upload recovery retain their existing behavior.

The setup and matching bundled service are built at
`D:\Mehta-ControlDesk-Tools\TallyConnector-1.3.16`. This build is separate from the
currently running 1.3.15 reader; building it does not restart an import. Do not
install or re-pair merely to refresh progress. Verify a completed import first.

Validation: the WinForms Release publish compiles this branch; the 1.3.15 upload
transport tests remain applicable to the unchanged recovery behavior. The new
blank-input interaction still needs a visible setup walkthrough before claiming
manual UI acceptance. No Tally data or CRM schema is changed by this fix.
