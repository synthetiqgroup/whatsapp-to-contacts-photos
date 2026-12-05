# Design — whatsapp-to-contacts-photos

Use a contact's WhatsApp profile photo as their photo in Google Contacts,
when they have one and the contact has no photo assigned by the owner.
Everything runs on the owner's phone (Termux) and Google account (Apps Script):
no third-party service, no dedicated app.

## Architecture

```
Android phone                                    Google account
┌──────────────────────────────┐                 ┌──────────────────────────┐
│ Termux                       │  signed HTTPS   │ Apps Script (web app)    │
│  Node + Baileys ─────────────┼────────────────►│  People advanced service │
│   │  (WhatsApp linked device)│                 │   ├ list of numbers      │
│   │                          │                 │   └ photo update         │
│  Termux:API                  │                 └────────────┬─────────────┘
│   ├ termux-keystore (HW key) │                              │
│   ├ termux-job-scheduler     │                 Google Contacts (sync)
│   └ termux-notification      │                              │
│                              │◄─────────────────────────────┘
└──────────────────────────────┘     photos stored locally by Android
```

## Apps and packages

| Item | Source | Reference version |
|---|---|---|
| Termux (`com.termux`) | F-Droid (main repository) | 0.118.3 (1002) |
| Termux:API (`com.termux.api`) | F-Droid (main repository) | 0.53.0 (1002) |
| Termux packages | `pkg install nodejs-lts git termux-api` | Node 24.23 (Termux, 2026-12-04); dev Mac aligned on `node@24` (Homebrew) |
| Baileys | npm `baileys` (without optional dependencies: `legacy-peer-deps`) | 7.0.2 |

Version policy — the application environment is pinned, the apps are not:

- **npm dependencies**: exact versions (`save-exact`), whole tree pinned by `package-lock.json`, installed with
  `npm ci`.
- **Node**: major version 24 required (`engines: ">=24 <25"`, `engine-strict`); held on the phone with
  `apt-mark hold nodejs-lts`, Homebrew `node@24` on the dev Mac. Upgrades are deliberate (procedure in INSTALL § 2.2).
  If it changes anyway, the run goes on with a warning (log, history, notification).
- **People API**: `v1`, fixed by the Apps Script manifest.
- **Development tools** (root `package.json`, not used on the phone): ESLint, clasp, pinned like the rest.
- Every history entry records the Node and Baileys versions used.
- Not pinned, on purpose: the Termux and Termux:API apps (F-Droid), the Apps Script runtime (Google), and WhatsApp's
  servers. A WhatsApp protocol change can break Baileys whatever its version: the run then fails visibly
  (ERROR in the notification and the history) and Baileys is upgraded on purpose.

Do not mix sources (Play Store, GitHub, IzzyOnDroid): same `sharedUserId`.
Out of scope: Termux:Widget, Tasker, Termux:GUI (not on F-Droid), Termux Vault.

## Business rules

1. Contacts concerned: contacts of the **Google account** (not SIM or "device") that are **also** on WhatsApp
   (matched by E.164-normalized number: Google's canonical form when it gives one; otherwise a number saved without a
   country code gets the script property `DEFAULT_COUNTRY_CODE`, France by default).
2. **Several numbers on WhatsApp**: the numbers are walked in the contact's order and the
   **first one that has a photo** wins. The source number is remembered; if it loses its photo and another one has
   a photo, the script switches.
3. Contact with a photo **assigned by the owner** (state `mine`) (photo of source CONTACT not set by the script) → never touched.
4. **Google profile photo** (source PROFILE, shown without being assigned to the contact) → counts as "no photo":
   overwritten by the WhatsApp photo (more often up to date). The only configurable rule: the script property
   `REPLACE_GOOGLE_PROFILE_PHOTOS` (default `true`). With `false`, the Google profile photo wins, and the rule is
   decided from the current state at every run, so changing the setting either way takes effect at the next run:

   | `false`, the contact has… | Action |
   |---|---|
   | A Google profile photo, no assigned photo | Nothing (the Google photo shows) |
   | A Google profile photo under a script photo | Remove the script photo and its marker: the Google photo shows again |
   | A script photo, no Google profile photo any more (the person deleted it) | Usual rules: the WhatsApp photo stays and is updated |
   | No Google profile photo | Usual rules |

   Apps Script checks again before each removal that the Google profile photo is still there, and `setPhoto`
   refuses a contact with one while the setting is `false`, whatever the phone asks. Back to `true`: the
   WhatsApp photos are set again at the next run.
   The distinction does not depend on the marker: People API gives the source of each photo
   (`photos[].metadata.source.type` = `CONTACT` or `PROFILE`, `default: true` for the generated initial).
   Only a `CONTACT` photo counts as a photo; the marker then tells "mine" from "the script's".
5. The script recognizes its own photos thanks to an **invisible marker** in the Google contact
   (`clientData`, key `wa-contact-photo`, not shown in Contacts): URL of the Google photo it set,
   WhatsApp photo id, source number. Current photo ≠ marker URL → it is mine.
   The state lives in the Google account: it survives a Termux reinstall or a change of phone.
   The image itself is never modified (no watermark, no added metadata).
6. Change detection: photo id returned by the WhatsApp profile photo request
   (Baileys drops it; the raw reply is read to get it). Download and upload only when the id
   or the source number changed.
7. Contact with no WhatsApp photo (on no number, or photo hidden from me) → **nothing is done**;
   if a script photo is in place, **the last one is kept**.
8. Photo set by the script, then deleted by the owner in Contacts → **the script sets it again**.
9. Resolution: full WhatsApp photo (~640 px), not the thumbnail.
   Android's Contacts app first shows a thumbnail and fetches the full resolution a little later
   (seen on 2026-12-04: a few seconds later, sharp photos). The contacts sync of the phone downloads thumbnails for
   every contact, and the full photo only when it is needed, usually when the contact is opened; it is then cached.
   Nothing on the Google side can change that: no setting or API asks the phone to download full photos in advance.
   Opening every contact automatically from Termux was rejected (fragile, intrusive, depends on the phone's maker).
10. Only the photo field and the `clientData` marker are modified (never the rest of the contact:
    birthdays, notes, etc. untouched).
11. Same number on two contacts → both get the same photo.
12. **Renumbered countries**: a current number with no WhatsApp account is replaced by its former number(s) when a
    rule knows them (Côte d'Ivoire: 10 digits since 2021, accounts often still on the 8-digit number). Never when the
    current number has an account. Rules, reasons and how to add a country: [LEGACY_NUMBERS.md](LEGACY_NUMBERS.md).

### Cases table

| Photo in Contacts | Retained WhatsApp photo | Action |
|---|---|---|
| None or Google profile photo | None | Nothing |
| None or Google profile photo | Photo | Set the photo + marker |
| Mine | Any | Nothing |
| The script's | None | Keep |
| The script's | Same id, same number | Nothing |
| The script's | Id or number changed | Update |
| The script's, replaced by mine | Any | It is mine → nothing |

## Interrupted writes (journal)

- A photo is set in two People API writes: the photo, then the marker. An execution stopped in between (Apps Script
  time limit while retrying on quota errors, outage) would leave a photo without a marker, taken for the owner's:
  never updated again, never removed by the rollback.
- `setPhoto_` notes its intent in script properties (`PENDING_PHOTO_<contact>`: WhatsApp photo id, number, time)
  before the first write, and removes the note once the marker is written, or once a failed write is cleaned up.
- At the start of every `list` / `setPhoto(s)` call and of the rollback, under the same lock,
  `recoverPendingPhotos_` handles the notes left behind: assigned photo without our marker → the marker is written
  (the photo is the one being written); nothing half done → note dropped; contact unreadable → note kept.
- A note older than 24 h is dropped without touching the contact: the owner may have set a photo since.
- No extra People API write in the normal case: script properties are not counted in the People quota.
- Rejected: a "pending" marker written in the contact first (one more People write per photo: ~50 % more quota).

## Rollback

- Apps Script function `removeScriptPhotos`, run **by hand from the editor** (Run button):
  not exposed by the web app, no need for Termux or WhatsApp.
- Removes **only the photos set by the script** (marker present and URL identical to the current photo),
  then clears the markers. Photos set by the owner are never touched.
  People API cannot delete a `clientData` entry (an empty list, an omitted field or an empty value are ignored):
  "clearing" the marker = giving it the value `none`, which is not a valid marker.
- One failing contact does not stop the others (error written to the log).
- Safe to run again: if the People API write quota or the Apps Script time limit cuts the work short,
  a new run picks up where it stopped (only contacts still marked are handled).
- Irreversible, except through Google Contacts → Settings → "Undo changes" (up to 30 days).

## Scheduling

- `termux-job-scheduler` starts a run at a **fixed interval**, persisted across reboots, only with a network.
  No catch-up logic: a missed run waits for the next one (`npm run sync` runs one at once).
- Interval chosen by the user (`setup.sh` asks, `npm run schedule -- <interval>` changes it), **3 days by default**,
  from **15 minutes** (Android minimum) to **10 days**. Why 10 days: WhatsApp unlinks a device unused for ~30 days,
  and the alert e-mail comes after 2 intervals + 1 day (21 days with 10 days), so it must come before the session is
  lost. Kept in `config.json` (`scheduleIntervalMs`) and sent with every run report.
- Short pause between WhatsApp requests (0.5 s) and between two batches of Google writes (2 s).
- Flow of a run (`termux/src/sync.js`): `list` → numbers of the contacts without a photo of mine → `onWhatsApp` in
  batches of 50 → profile photo number by number, in each contact's order, stopping at the first one that has a photo
  (a single request per number) → **WhatsApp closed** → download and `setPhotos` in batches of 5 photos
  (one round trip to the web app per batch, ~2.5 s each; a batch is split when its photos exceed 4.5 MB).
  One failing contact does not stop the others; 3 failures in a row stop the run.
- Options: `--dry-run` (nothing is written), `--limit N` (at most N photo writes).
- Rollback and phone run never overlap: `removeScriptPhotos` takes the web app lock.
- Single run on the phone: `run.lock` in the data directory holds the pid and the boot id. A lock left by an earlier
  boot (phone restarted during a run) is ignored, even if its pid now belongs to another process.

## WhatsApp session

- **Permanent**, linked once with a **pairing code** (no QR).
- Device name: "Google Chrome (Ubuntu)" (standard preset; a custom name makes WhatsApp reject the pairing code).
  The run history makes this device recognizable (last active time).
- Connection open **only during the run**, then socket closed **without logging out of the account**
  → the "last active" time shown by WhatsApp = time of the last run.
- Session files **encrypted at rest** with a key derived from the Android hardware keystore.
- WhatsApp removes a linked device unused for ~30 days: any interval allowed (10 days at most) keeps it.

## Run history

- Every run is recorded: start, end, result, number of photos updated (encrypted like the session).
  File `history.enc` in the data directory (last 500 runs), read by `npm run history`.
  A run is recorded **when it starts** (before taking the lock) and again when it ends. A run cut short (phone
  restarted, process killed) keeps an entry with no end; the next run marks it `INTERRUPTED`. Seen on 2026-12-04:
  a reboot cut a scheduled run after ~20 photos, the next run counted them `unchanged` and set the other 48.
  A scheduled run also writes its output (without phone numbers) to `run.log`, framed by "scheduled job started" /
  "scheduled job ended (exit N)" lines written by the shell script itself (so the log shows Android started the job
  even if Node fails at once), and ends with a notification. `run.log` is trimmed to its last 2000 lines past ~1 MB.
  The script sets `HOME`, `PREFIX`, `PATH` and `TMPDIR` itself, in case the job starts with a minimal environment.
- Purpose: compare with WhatsApp's "last active". WhatsApp activity more recent than the
  last run in the history = session used by someone else → revoke.
- No automatic check of the number of linked devices (deemed unnecessary).

## Monitoring (dead man's switch)

- A run that stops silently (phone off or lost, job cancelled by a force stop, Termux removed, WhatsApp session
  revoked) would otherwise go unnoticed: notifications only show runs that happen.
- Every real run (not `--dry-run`) ends with a best-effort `reportRun` call to the web app: `ok` (the run went to the
  end, even with a few failed photos), counts, error, and the scheduling interval. Stored in script properties
  (`LAST_RUN`, `LAST_OK_AT`, `RUN_INTERVAL_MS`).
- `apps-script/Heartbeat.gs`: a daily time-driven trigger (`checkHeartbeat`) e-mails the account owner
  (`MailApp`, to the account itself) when the last successful run is older than **2 intervals + 1 day**
  (two missed runs and a margin: 7 days for the default 3-day interval, 21 days for 10 days), then every 3 days
  while it lasts. Derived from the interval the phone reports, so changing the interval on the phone is enough.
  `HEARTBEAT_MAX_AGE_DAYS`, when set, replaces the computed delay. Interval unknown (older phone version): 3 days.
  Before any report, the delay counts from the trigger installation.
- Extra permissions: `script.send_mail`, `script.scriptapp` (triggers), `userinfo.email` (owner address).
- Rejected: a bulk-write guard (stop if a run would change many photos at once): the stakes (contact photos, with
  a rollback) do not justify it.

## Releases and quality

- The phone runs a **release**, a `vX.Y.Z` tag described in `CHANGELOG.md`, never the tip of `main`.
  `termux/setup.sh` installs from scratch or updates to the latest tag; it is idempotent.
- CI (GitHub Actions, `.github/workflows/ci.yml`) on every push: ESLint, private data check, all tests,
  shellcheck, gitleaks over the whole history. Actions pinned by commit SHA, gitleaks by version and checksum.
- `npm run deploy` (root, development only): tests, `clasp push`, new version, the single web app deployment moved
  to it (same URL). Deployment ids are never printed. clasp is pinned in the root `package.json`.

## Public repository and private data

- The repository is public (organization `synthetiqgroup`). Nothing in it is personal: no web app URL, no phone
  number (examples use fictitious ones), no e-mail address other than GitHub noreply ones, no key, no contact name
  (names only appear in the Apps Script execution log of the account).
- Three layers stop a leak: the pre-commit hook (`.githooks/pre-commit`: `scripts/check-secrets.mjs`, then gitleaks
  with `.gitleaks.toml`), the CI (same checks, whole history), GitHub secret scanning with push protection.
- Commits are authored with the GitHub noreply address (history rewritten once before going public).
- The phone clones over HTTPS: no deploy key, no GitHub credential on the phone.

## Interface

- npm commands in `termux/` (`sync`, `history`, `schedule`, `pair`, `google-check`...), listed in INSTALL and
  OPERATIONS; `termux/setup.sh` for install and update.
- End-of-run notification (`termux-notification`) after a scheduled run: result, counts, warnings.
- Not implemented (idea): a `photos` menu in Termux (`termux-dialog`) and notification buttons.

## Apps Script security

- Web app "execute as me", access "anyone" (call not authenticated by Google),
  protected by **request signatures**.
- Signing key generated in the **Android Keystore** through `termux-keystore`: not exportable.
  Apps Script only knows the **public key** (script properties, outside the code).
- Every request: `{msg, sig}`, where `msg` is the JSON string `{v: 1, ts, nonce, action, params}` and `sig` its
  ECDSA P-256 / SHA-256 signature (DER, base64). The signature is checked **before** reading `msg`.
  Rejected when the signature is invalid, the timestamp is outside the window (±5 min) or the nonce was already seen
  (CacheService, 15 min). An unauthenticated caller only gets `unauthorized`; the reason is in the Apps Script log.
- One call at a time (`LockService`).
- Termux side: URL in `config.json` in the data directory (outside the repository); 3 min timeout per call
  (Apps Script may retry for up to ~75 s on a quota error).
- Minimal API:
  - `ping` → `{pong: true, time}` (check).
  - `list` → `resourceName`, numbers (in the contact's order), photo state (none / mine / script + marker), whether
    a Google profile photo exists, and the `REPLACE_GOOGLE_PROFILE_PHOTOS` setting. No names or other fields.
  - `setPhoto(resourceName, jpegBase64, waPhotoId, sourceNumber)` → `updateContactPhoto`, then marker write
    (`updateContact`, `updatePersonFields=clientData`); returns the URL of the new photo.
  - `setPhotos(items)` → up to 10 `setPhoto` in one request; one result per contact (`ok`, `url` or `error`),
    one failing contact does not stop the others. This is what the run uses.
  - `removePhotos(resourceNames)` → up to 10 removals of script photos covering a Google profile photo (rule 4,
    only while `REPLACE_GOOGLE_PROFILE_PHOTOS=false`); one result per contact.
  - Rollback is **not** exposed (editor only).
- Apps Script execution history = trace of the calls.
- Backup of what needs one (web app URL, etc.) in a password manager.

## Risk for the WhatsApp account

Baileys is an unofficial client: using it breaks WhatsApp's terms, a ban is possible.
Risk **accepted** given the volume (one run every 3 days, read-only, spaced requests, no message sent).
Alternatives studied and rejected: official API (no access to other people's photos), whatsapp-web.js (same risk,
heavier), third-party apps (third-party service), screen automation (fragile), WhatsApp's local cache
(needs root, phone not rooted).

## Threat model (summary)

| Item | Severity if stolen | Protection |
|---|---|---|
| WhatsApp session | High (read/send messages) | Termux sandbox, hardware-key encryption, visible and revocable in WhatsApp, history vs last active |
| Signing key | Medium (read the numbers, change photos) | Not exportable (Keystore) |
| Apps Script URL | Low | Useless without a valid signature |
| Google account | — | The account's usual protection |

An attacker able to steal the session from the phone already has far more serious things to go after than WhatsApp.

## Points to validate during implementation

- [x] Baileys 7.0.2: pairing and requests validated on the phone on 2026-12-04 (`npm run pair`, `npm run probe`).
      `onWhatsApp` returns JIDs `<number>@s.whatsapp.net`. The photo reply holds `id` (numeric, stable between
      two requests), `hash` (base64), `direct_path`; image `type: image` at 640×641 px, JPEG of 30 to 60 KB.
      "No photo / hidden photo" case (errors 404 / 401) seen for real on 2026-12-04: 55 contacts without a WhatsApp
      photo in the first dry run, handled without error.
      Details:
      - `requestPairingCode(number)` on the first `qr` event; pairing ends with a
        "restart required" close (515) then a reconnection. `creds.registered` is never set by Baileys:
        a paired session is recognized by `creds.account`.
      - `profilePictureUrl(jid, 'image')` only returns the URL; the id is read from the raw reply
        (`<picture id=… url=…>`) captured on the `CB:iq,,picture` event during Baileys' request
        (which adds the `tctoken` privacy token itself). Errors 404 = no photo, 401 = hidden.
      - `onWhatsApp(...E.164 numbers)` to match the numbers.
      - Name shown in the pairing request: `${browser[1]} (${browser[0]})`. With a custom name
        ("Termux Contact Photos"), WhatsApp rejected the code ("Couldn't link device") on 2026-12-04; with Baileys'
        standard preset (`Browsers.ubuntu('Chrome')`): pairing succeeded on 2026-12-04, device shown as
        "Google Chrome (Ubuntu)" in Linked devices.
- [x] `termux-keystore`: EC (256/384/521) and RSA (2048/3072/4096), keys in secure hardware, no user
      authentication. `sign` reads stdin and writes the raw signature (ECDSA: DER). Keys `wcp-sign` (EC P-256) and
      `wcp-session` (RSA 2048) created on 2026-12-04; signatures verified off the phone with the public key (x, y) only.
- [x] ECDSA P-256 verification in Apps Script: no native verification and no third-party library → `P256.gs`,
      a BigInt implementation of about a hundred lines (verification only). Tested against Node's crypto and on the
      phone's real signatures. Web app deployed on 2026-12-04; a request signed by another key is rejected.
      End to end from the phone on 2026-12-04: `ping` and `list` signed by `wcp-sign` accepted (~3 s per call),
      125 contacts, states none 121 / mine 3 / script 1 (the test contact), consistent with `diagnose`.
- [x] Session encryption: `termux-keystore` can only sign. RSA PKCS#1 v1.5 signature of a fixed challenge → HKDF →
      AES-256-GCM key. Determinism of the `SHA256withRSA` signature checked on 2026-12-04 (two identical signatures).
      Implemented (`termux/src/crypto.js`, `auth-state.js`) and used by pairing.
- [ ] Stability of the Google photo URL between two reads (used to recognize the photos set by the script).
      Stable over a few minutes on 2026-12-04. Test contact deleted on 2026-12-04 (the rollback would have removed
      its photo): the check is done on real photos — a "script" contact must stay so from one run to the next
      over several days (`unchanged` stable, no contact switching to `mine`).
- [x] Photo sources returned by `people.connections.list` (`personFields=photos,clientData`) on real contacts:
      `CONTACT:default` (initial), `CONTACT` (assigned), `PROFILE` / `PROFILE:default` in addition. Validated on
      2026-12-04 on 124 contacts.
- [x] Device name actually shown by WhatsApp: "Google Chrome (Ubuntu)" (custom name rejected at pairing).
- [ ] People API write quotas from Apps Script (one rollback removal = 2 writes: photo + marker).
      Measured on 2026-12-04, no quota error: first full run, 61 photos (~120 writes) in 6 min 54,
      i.e. ~6.8 s per photo (re-read + photo + marker in Apps Script); rollback of 66 photos (~130 writes) in two
      executions (52 in 4 min, time limit reached, then 14), ~4.7 s per contact. To follow during the rest of the
      test plan.
- [x] `clientData` readable and writable through Apps Script's People advanced service, invisible in Google Contacts
      web (contact page and edit form) and in the Android Contacts app. Validated on 2026-12-04.

## Repository layout

```
termux/        Node project (Baileys, signing, encryption, run, scheduling), setup.sh (install / update)
apps-script/   Code.gs (People API), WebApp.gs + P256.gs (signed web app), Heartbeat.gs (alert e-mail),
               Diagnostics.gs (validation), appsscript.json (People service, permissions, web app settings),
               test/ (Node tests)
scripts/       check-secrets.mjs (private data check), deploy.mjs (Apps Script deployment)
.githooks/     pre-commit hook
.github/       CI
docs/          design, installation, operations
```

Never in the repository: WhatsApp session, run history, local state, web app URL, keys.
