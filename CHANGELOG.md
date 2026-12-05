# Changelog

Releases are `vX.Y.Z` tags; the phone runs the latest one (`sh termux/setup.sh update`).
A release that changes `apps-script/` also needs `npm run deploy` (see docs/OPERATIONS.md, "Update").

## v1.4.0 — 2026-12-05

- New script property `REPLACE_GOOGLE_PROFILE_PHOTOS` (default `true`, unchanged behaviour). With `false`, a
  contact who has a photo on their own Google account keeps it: no WhatsApp photo is set over it, and the ones
  already set are removed at the next run (only if the Google photo is still there). New counters `removed` and
  `profileKept`.
- Needs `npm run deploy` (no new permission) and `sh termux/setup.sh update` on the phone. Update the phone
  before setting `false`: an older phone would only get refused writes.

## v1.3.0 — 2026-12-05

- Interval chosen by the user: `setup.sh` asks (Enter = 3 days), `npm run schedule -- <interval>` changes it,
  from 15 minutes to 10 days (WhatsApp unlinks a device unused for ~30 days).
- The alert e-mail follows the interval: no successful run for 2 intervals + 1 day (7 days with 3 days).
  `HEARTBEAT_MAX_AGE_DAYS` still forces a fixed delay.
- Write journal in Apps Script: a photo write cut short between the photo and its marker is completed at the next
  call (or by the rollback), instead of leaving a photo taken for the owner's.
- Needs `npm run deploy` (no new permission) and `sh termux/setup.sh update` on the phone.

## v1.2.0 — 2026-12-04

- Renumbered countries: a contact saved with a current number that has no WhatsApp account is looked up under its
  former number, when a rule knows it. First rule: Côte d'Ivoire (10 digits since 2021-01-31). Countries without a
  rule are not affected. New counter `viaFormerNumber`. See docs/LEGACY_NUMBERS.md to add a country.
  Phone only: `sh termux/setup.sh update`, nothing to deploy on the Apps Script side.

## v1.1.1 — 2026-12-04

- Validated end to end from scratch: new Apps Script project, Termux and Termux:API reinstalled, `setup.sh`,
  first scheduled run.
- `setup.sh` and INSTALL: format of the WhatsApp number, of the public key to paste, how to find the web app URL
  again, and the first scheduled run that Android often starts right away.

## v1.1.0 — 2026-12-04

- Numbers saved without a country code use the script property `DEFAULT_COUNTRY_CODE` (France, `33`, when unset):
  the project works outside France.
- Installation guide: what you need, order of the steps, script properties, running a function and granting
  permissions in the Apps Script editor.

## v1.0.0 — 2026-12-04

First release, validated on a real phone and Google account (full run, rollback, idempotent second run,
scheduled runs with Termux closed and after a reboot, recovery after an interrupted run).

- WhatsApp profile photos set in Google Contacts for contacts without a photo of yours; your own photos are never
  touched; a Google profile photo counts as no photo. Photos set by the script carry an invisible marker.
- Rollback from the Apps Script editor (`removeScriptPhotos`): removes only the script's photos.
- Signed Apps Script web app (ECDSA P-256 key in the Android hardware keystore), nonce and time window checks.
- WhatsApp session and run history encrypted with a key derived from the keystore.
- Scheduled run every 3 days (`termux-job-scheduler`), notification after each run, encrypted history,
  `npm run schedule -- status` with the estimated next run.
- Alert e-mail when no run has succeeded for 7 days (`apps-script/Heartbeat.gs`). Needs `installHeartbeatTrigger`
  once in the editor.
- `termux/setup.sh`: install from scratch or update to the latest release, idempotent.
- `npm run deploy`: Apps Script deployment keeping the web app URL.
- Node 24 pinned (engines, `engine-strict`, `apt-mark hold`); npm dependencies pinned by the lock files.
- CI: ESLint, private data check, tests, shellcheck, gitleaks. Pre-commit hook with the same checks.
- Documentation: design, installation, operations runbook. MIT license.
