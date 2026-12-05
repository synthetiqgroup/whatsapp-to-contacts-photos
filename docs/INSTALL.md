# Installation — whatsapp-to-contacts-photos

## What you need

- The Google account that holds the contacts (Google Contacts).
- An Android phone for Termux, with the Termux and Termux:API apps from F-Droid. It must stay on and online
  most of the time: it runs the job. It can be the phone that has WhatsApp, or another one.
- The phone that has your WhatsApp account, to link Termux as a device (Linked devices, like WhatsApp Web).
- A computer is handy for § 1 (copying files into the Apps Script editor), not required afterwards.

## Order

1. § 1 — Apps Script: create the project, deploy the web app, note its URL. About 15 minutes.
2. § 2.0 — phone: one script. It prints the phone's public key: paste it into the script property
   `SIGNING_PUBLIC_KEY` (§ 1, "Script properties"), then give the script the web app URL. It then pairs
   WhatsApp, makes a dry run and schedules the job.
3. § 1, "Alert e-mail when runs stop": install the daily check.
4. First real run: `npm run sync` on the phone.

§§ 2.1 to 2.8 describe by hand each step of the phone script (troubleshooting, or install without it).
Day-to-day operations and incidents: [OPERATIONS.md](OPERATIONS.md).

## 1. Apps Script (Google account)

### Create the project

1. Open <https://script.google.com> with the Google account that holds the contacts → **New project**.
   Rename it `whatsapp-to-contacts-photos`.
2. **Project Settings** (gear icon) → tick **Show "appsscript.json" manifest file in editor**.
3. In the editor, recreate the files of `apps-script/` by copying their content:
   - `appsscript.json` (replaces the existing content);
   - `Code.gs` (replaces the default `Code.gs`);
   - `Diagnostics.gs`, `Heartbeat.gs`, `P256.gs`, `WebApp.gs` (**+** button → Script, named `Diagnostics`,
     `Heartbeat`, `P256`, `WebApp`).
4. Save. The **People API** advanced service is enabled by the manifest
   (it shows under **Services** in the left column).

Or from the command line, with the [clasp](https://github.com/google/clasp) version pinned in the repository
(computer with Node 24, repository root, after `npm ci`): enable "Google Apps Script API" at
<https://script.google.com/home/usersettings>, then:

```bash
npx clasp login
```

```bash
npx clasp create --type standalone --title whatsapp-to-contacts-photos --rootDir apps-script
```

```bash
git checkout apps-script/appsscript.json && npx clasp push --force
```

(`clasp create` overwrites the manifest, hence the `git checkout`.) For a project already created by hand,
`npx clasp clone <script id> --rootDir apps-script` instead of `create` (script id: **Project Settings** → **IDs**).
`.clasp.json` and `~/.clasprc.json` stay out of the repository. `npm run deploy` (below) needs them.

### Script properties

**Project Settings** (gear icon) → **Script properties** → **Edit script properties** → **Add script property**,
then **Save script properties**. No redeploy needed after a change.

| Property | Required | Value |
|---|---|---|
| `SIGNING_PUBLIC_KEY` | yes | The line printed on the phone by `termux/setup.sh` or `npm run public-key`, copied whole, braces and quotes included: `{"x":"<64 hex characters>","y":"<64 hex characters>"}`. Not a secret. Replace it if the phone's `wcp-sign` key is recreated. |
| `DEFAULT_COUNTRY_CODE` | if not in France | Country calling code, digits only (`44`, `1`, `49`…), used for numbers saved without one (`07…`). Default `33` (France). Numbers saved as `+…` are not affected. |
| `REPLACE_GOOGLE_PROFILE_PHOTOS` | no | `true` (default): the WhatsApp photo replaces the photo a person put on their own Google account. `false`: that Google photo is kept, and WhatsApp photos already set over it are removed at the next run. Details: DESIGN, rule 4. |
| `HEARTBEAT_MAX_AGE_DAYS` | no | Days without a successful run before the alert e-mail. Leave it unset: the delay then follows the phone's interval (2 intervals + 1 day, 7 days with 3 days). |

The project's time zone (`timeZone` in `appsscript.json`, `Europe/Paris`) sets the hour of the daily check
and the dates in the Apps Script log; change it before pushing if needed.

### Run a function from the editor

Several steps below run a function by hand (validation, heartbeat, rollback):

1. Open <https://script.google.com> → the project `whatsapp-to-contacts-photos`.
2. In **Files** (left column), click the file that holds the function (e.g. `Heartbeat.gs`).
3. In the toolbar above the code, pick the function in the drop-down list next to **Run** / **Debug**,
   then click **Run**.
4. The result shows in the **Execution log** at the bottom.

**Permissions** — the first run, and the first run after `appsscript.json` asks for more (new `oauthScopes`),
opens **Authorization required**:

1. **Review permissions** → pick the Google account.
2. "Google hasn't verified this app": normal, the project is yours and was never submitted to Google.
   **Advanced** → **Go to whatsapp-to-contacts-photos (unsafe)**.
3. Check the list (contacts, send e-mail as you, manage triggers, see your e-mail address), tick every box offered,
   then **Allow**.

Until new permissions are granted, the web app may refuse the phone's calls: grant them right after a deployment
that adds some (`npm run deploy` reminds it). Granted permissions: <https://myaccount.google.com/permissions>.

### Validate (optional, functions of `Diagnostics.gs`)

`diagnose` alone is a good first check: read-only, it shows what the script sees of the contacts. The other
functions test a full write/rollback cycle on a throwaway contact. Run them as described above, in this order.

| Order | Function | What it checks |
|---|---|---|
| 1 | `diagnose` | Read-only. Breakdown of photos (none / initial / Google profile / assigned) and ignored numbers. |
| 2 | `testCreateContact` | Creates the contact "ZZ test whatsapp-to-contacts-photos". |
| 3 | `testSetPhoto` | Sets the test image and the marker; reads the state back (must be `script`). |
| — | *(by hand)* | Open the test contact in the Contacts app (web and Android): the photo is there, the marker shows nowhere. |
| 4 | `testReread` | A few minutes later: URL stable, state still `script`. |
| — | *(optional)* | Replace the photo by hand in Contacts, then `testReread` → state `mine`. |
| 5 | `testRollback` | Photo removed if it comes from the script, marker cleared. |
| 6 | `testDeleteContact` | Deletes the test contact. |

### Web app (called by the phone)

Deployed "execute as me", access "anyone" (settings fixed by `appsscript.json`).
Google does not authenticate the caller: every request must be signed by the phone's `wcp-sign` key,
otherwise the answer is `{"ok":false,"error":"unauthorized"}`.

**First deployment**, in the editor: **Deploy** → **New deployment** → gear icon → **Web app**;
**Execute as: Me**, **Who has access: Anyone** → **Deploy**. Google asks for the permissions
([Permissions](#run-a-function-from-the-editor)), then shows the **Web app URL**:
`https://script.google.com/macros/s/…/exec`. Copy it: the phone needs it in § 2.0.

**Find the URL again**: **Deploy** → **Manage deployments** → the active deployment (type **Web app**) →
**URL** → **Copy**. Take the URL ending in `/exec`; the one under **Deploy** → **Test deployments** ends in `/dev`,
only works for you signed in, and the phone cannot use it. On the phone, once saved:
`cat ~/.local/share/whatsapp-to-contacts-photos/config.json`.
With clasp instead: `npx clasp create-version "v1"`, then `npx clasp create-deployment -V 1 -d "v1"`.

The URL **never** goes into the repository; keep a copy in your password manager. Anyone who has it still needs
the phone's key to get an answer.

**Updates** (new release that changes `apps-script/`), keeping the same URL:

- with clasp set up (§ 1, "Create the project"), from the repository root: tests, push, new version, web app
  moved to it:

  ```bash
  npm run deploy -- "what changed"
  ```

- in the editor: paste the changed files, then **Deploy** → **Manage deployments** → pencil →
  **Version: New version** → **Deploy**.

If the update adds permissions (`oauthScopes` in `appsscript.json`), grant them right away by running any
function ([Permissions](#run-a-function-from-the-editor)).

**Public key** — the property `SIGNING_PUBLIC_KEY` ([Script properties](#script-properties)), given by the
phone in § 2.0.

Quick check from any computer (must answer `unauthorized`, since the request is not signed):

```bash
curl -sL https://script.google.com/macros/s/DEPLOYMENT_ID/exec
```

### Alert e-mail when runs stop (dead man's switch)

Every real run of the phone reports its result to the web app (`reportRun`). A daily check e-mails the
account owner when no run has gone to the end for 2 intervals + 1 day (7 days with the default 3-day interval;
phone off or lost, job cancelled, WhatsApp session revoked...), then every 3 days while it lasts. It follows the
interval chosen on the phone: nothing to change here when you change it. In the editor, file `Heartbeat.gs`, run once
(see [Run a function from the editor](#run-a-function-from-the-editor)):

1. `installHeartbeatTrigger` — creates the daily trigger. Google asks for the extra permissions (send e-mail as you,
   manage triggers, see your e-mail address): grant them. Expected log:
   `Daily heartbeat check installed (around 9:00). Alert after 7 days (2 run intervals + 1 day) without a successful run.`
2. `testHeartbeatMail` — sends the e-mail "whatsapp-to-contacts-photos: test e-mail" to the account's Gmail.
   Expected log: `Triggers: checkHeartbeat`.

The trigger also shows in the editor under **Triggers** (clock icon, left column).

A fixed delay can be forced with the script property `HEARTBEAT_MAX_AGE_DAYS` (unset by default).
`removeHeartbeatTrigger` stops the checks.

### Rollback

Function `removeScriptPhotos` in `Code.gs`, run from the editor. It removes only the photos
set by the script and clears the markers. If the log shows "remaining" or "failed" above 0, run it again.
It takes the same lock as the web app: if a phone run is in progress, it waits up to 1 min, then
stops without doing anything ("A phone run is using the web app"); run it again after the phone run.

## 2. Termux (phone)

### 2.0 Quick install (one script)

Prerequisites: the web app deployed and its URL at hand (§ 1); Termux and Termux:API installed from F-Droid,
battery set to unrestricted (§ 2.1). In Termux:

```bash
pkg install -y git && git clone https://github.com/synthetiqgroup/whatsapp-to-contacts-photos.git ~/whatsapp-to-contacts-photos && sh ~/whatsapp-to-contacts-photos/termux/setup.sh
```

`termux/setup.sh` moves to the latest release (`vX.Y.Z` tag), upgrades the packages, installs and holds Node,
checks Termux:API, creates the keystore keys, installs the dependencies and runs the tests, prints the public key
for `SIGNING_PUBLIC_KEY` and asks for the web app URL, checks the web app, pairs WhatsApp (asks for your number),
makes a dry run and asks how often to run (Enter = every 3 days; from 15m to 10d). It stops at the first problem with what to do; run it
again once fixed: the steps already done are skipped.

When it prints the public key, a line like `{"x":"<64 hex characters>","y":"<64 hex characters>"}`, copy it whole (braces and quotes
included) into the property `SIGNING_PUBLIC_KEY` ([Script properties](#script-properties)) and save, before
pasting the URL: the script checks the web app right after. The permissions must be granted already (first
deployment, or `installHeartbeatTrigger`), otherwise Google answers with an authorization page and the check fails.
When it asks for your WhatsApp number: `+`, country code, number without its leading 0, no spaces
(`06 12 34 56 78` in France → `+33612345678`). Without the `+` it is refused; run the script again. Copy and paste in Termux: long press on the text →
**Select** / **Copy**; long press → **Paste**. To move a value between the phone and a computer, send it to
yourself (e-mail, notes) — the public key and the URL are not secrets in themselves, but keep the URL private.
During pairing, the script shows an 8-character code (also as a notification): enter it in WhatsApp →
**Linked devices** → **Link a device** → **Link with phone number instead** (details in § 2.5).

Update to the latest release later (code, dependencies, tests, check; the schedule and the data are kept):

```bash
sh ~/whatsapp-to-contacts-photos/termux/setup.sh update
```

The sections below describe each step by hand. All commands are typed in Termux, one at a time, in order.
The expected result is given under each one.

### 2.1 Apps (F-Droid only)

Termux and Termux:API must come **from the same source** (same signature): F-Droid, main repository.
Do not mix with the Play Store, GitHub or IzzyOnDroid.

1. Check where Termux comes from:

   ```bash
   termux-info | grep TERMUX_APK_RELEASE
   ```

   Expected: `TERMUX_APK_RELEASE=F_DROID`. Otherwise: uninstall Termux and reinstall it from F-Droid
   (<https://f-droid.org/packages/com.termux/>).

2. Install **Termux:API** from F-Droid: <https://f-droid.org/packages/com.termux.api/>.

3. Android Settings → Apps → **Termux** and **Termux:API** → Battery → **Unrestricted**, and allow
   **background activity** if the phone offers it as a separate setting (otherwise Android may put Termux to
   sleep during pairing or cut the scheduled run). Allow **notifications** for Termux:API.

### 2.2 Packages

```bash
pkg update && pkg upgrade -y
```

If a question is about a configuration file (`*** ... (Y/I/N/O/D/Z) [default=N] ?`), answer `N`.

```bash
pkg install -y nodejs-lts git termux-api
```

Checks:

```bash
node --version
```

Expected: `v` followed by the LTS version (note the major number: a development computer must use the same one).

Hold Node at this version, so that a later `pkg upgrade` never changes it behind our back:

```bash
apt-mark hold nodejs-lts
```

Expected: `nodejs-lts set on hold.` Check with `apt-mark showhold`. `pkg upgrade` then upgrades everything except
Node (it lists `nodejs-lts` as "kept back"). The project expects Node **24** (`engines` in `termux/package.json`,
`EXPECTED_NODE_MAJOR` in `termux/src/runtime.js`); `npm ci` refuses another major version (`engine-strict`).

Upgrading Node on purpose, later:

```bash
apt-mark unhold nodejs-lts && pkg upgrade -y nodejs-lts
```

```bash
cd ~/whatsapp-to-contacts-photos/termux && npm ci && npm test && npm run sync -- --dry-run
```

then hold it again (`apt-mark hold nodejs-lts`). For a new **major** version, also update `engines`,
`EXPECTED_NODE_MAJOR` and the development computer in the repository first.
If Node changes anyway, runs go on but every log line, history entry and notification carries a warning.

```bash
termux-battery-status
```

Expected: a JSON object (`{"health": ..., "percentage": ...}`). If the command hangs, Termux:API was not
installed from the same source as Termux, or the Termux:API app was never opened.

```bash
termux-keystore list
```

Expected: `[]` (no key yet) or the list of existing keys.

### 2.3 Code

The repository is public: no GitHub account or key on the phone.

```bash
git clone https://github.com/synthetiqgroup/whatsapp-to-contacts-photos.git ~/whatsapp-to-contacts-photos
```

The phone runs a **release** (tag `vX.Y.Z`, listed in [CHANGELOG.md](../CHANGELOG.md)), not the latest commit:

```bash
cd ~/whatsapp-to-contacts-photos && git fetch --tags && git checkout "$(git tag -l 'v*' --sort=-v:refname | head -n 1)"
```

Update later: `sh termux/setup.sh update` (§ 2.0) does the same, then `npm ci` and the tests.
The data directory (`~/.local/share/whatsapp-to-contacts-photos`) is outside the repository: deleting and
cloning the repository again loses nothing.

### 2.4 Android keystore keys (`termux-keystore`)

Two keys, created once, **not exportable** (they never leave the hardware keystore):

| Alias | Type | Purpose |
|---|---|---|
| `wcp-sign` | EC P-256 | Sign the requests sent to the Apps Script web app |
| `wcp-session` | RSA 2048 | Derive the encryption key of the WhatsApp session (deterministic RSA signature) |

The `-u` option is deliberately left out: with it, the key would only be usable after a recent unlock
of the phone, which would block scheduled runs.

```bash
termux-keystore generate wcp-sign -a EC -s 256
```

```bash
termux-keystore generate wcp-session -a RSA -s 2048
```

```bash
termux-keystore list -d
```

Expected: both aliases, with their **public** parameters (safe to copy).

> The keys are bound to the Termux app: uninstalling Termux or clearing its data destroys them.
> New ones must then be created, the public key updated on the Apps Script side, and WhatsApp paired again.

#### Checks

EC signature (two runs → two **different** signatures, normal for ECDSA):

```bash
printf 'test' | termux-keystore sign wcp-sign SHA256withECDSA | base64 -w0; echo
```

Verifiable signature:

```bash
printf 'test' > $PREFIX/tmp/msg && termux-keystore sign wcp-sign SHA256withECDSA < $PREFIX/tmp/msg > $PREFIX/tmp/sig && termux-keystore verify wcp-sign SHA256withECDSA $PREFIX/tmp/sig < $PREFIX/tmp/msg
```

Deterministic RSA signature (two runs → the **same** digest; throwaway test message,
different from the real challenge used to derive the key):

```bash
printf 'determinism check' | termux-keystore sign wcp-session SHA256withRSA | sha256sum
```

### 2.5 Node project and WhatsApp pairing

Dependencies (versions pinned by `termux/package-lock.json`; `termux/.npmrc` avoids installing
Baileys' optional dependencies, such as `sharp`, which do not build on Android):

```bash
cd ~/whatsapp-to-contacts-photos/termux && npm ci
```

The `install-scripts` warnings are expected (npm blocks install scripts, none is needed).

Local tests (no access to WhatsApp or the keystore):

```bash
npm test
```

Expected: `ℹ fail 0`.

#### Pairing (once)

Replace the number with **your own WhatsApp number**, in international format: `+`, country code, number without
its leading 0, no spaces (`06 12 34 56 78` in France → `+33612345678`):

```bash
npm run pair -- +447700900123
```

To see the details of the exchange if it fails: `WCP_LOG_LEVEL=info npm run pair -- +447700900123`.

1. The script derives the encryption key from the keystore (`wcp-session`) and checks that it is stable.
2. It prints an 8-character **pairing code** (also sent as a notification).
3. In WhatsApp: **Linked devices** → **Link a device** → **Link with phone number instead** → enter the code.
4. The script prints `Paired as …`, waits 20 s for the initial sync, saves the encrypted session
   and disconnects (without unlinking the device).

The device shows in **Linked devices** as **"Google Chrome (Ubuntu)"**.

The session is stored encrypted in `~/.local/share/whatsapp-to-contacts-photos/session.enc`
(outside the repository, readable by Termux only).

#### Photo check (read-only)

With one or more numbers of contacts who have a WhatsApp photo:

```bash
npm run probe -- +447700900456 +447700900789
```

For each number: presence on WhatsApp, photo id and URL path (twice, to check
they are stable), size of the downloaded image. Changes nothing.

#### Pair again

In WhatsApp, unlink the device (**Linked devices** → the device → **Log out**), then:

```bash
rm ~/.local/share/whatsapp-to-contacts-photos/session.enc
```

and run `npm run pair` again.

### 2.6 Apps Script web app

Public key to copy into the script property `SIGNING_PUBLIC_KEY` ([Script properties](#script-properties)):

```bash
cd ~/whatsapp-to-contacts-photos/termux && npm run public-key
```

Save the web app URL (stored in `~/.local/share/whatsapp-to-contacts-photos/config.json`,
outside the repository):

```bash
npm run set-url -- https://script.google.com/macros/s/DEPLOYMENT_ID/exec
```

Check (read-only: a signed `ping`, then the contact list summarized as counts):

```bash
npm run google-check
```

Expected: `ping: {"pong":true,…}` then `list: N contacts, … photo states {…}`.
`Web app refused ping: unauthorized` means the script's public key does not match `wcp-sign`
(or the phone's clock is more than 5 minutes off); the details are in **Executions** in the Apps Script editor.

### 2.7 Full run

A run: contact list (web app), WhatsApp photo lookup (only for contacts without a photo of mine,
one request per number, 0.5 s between two requests), WhatsApp closed, then the photos to set or
update are sent in batches of 5 (2 s between two batches). Never prints a phone number: only counts and contact ids
(`people/c…`). Every run is written to the encrypted history (`history.enc` in the data directory).

Dry run (writes nothing in Contacts):

```bash
npm run sync -- --dry-run
```

Limited run (at most N photos set), then full run:

```bash
npm run sync -- --limit 5
```

```bash
npm run sync
```

A run repeated with no change must write nothing (`set: 0`, `updated: 0`). If one contact fails, the others
go on; after 3 failures in a row, the run stops (the next one picks up). Exit code: 0 = OK,
3 = finished with failures, 1 = stopped.

Run history:

```bash
npm run history
```

### 2.8 Scheduling

Periodic run with `termux-job-scheduler` (survives reboots, only with a network). Interval: **3 days** suggested,
from **15 minutes** (Android minimum) to **10 days** (WhatsApp unlinks a device unused for ~30 days, and the alert
e-mail must come before: [DESIGN](DESIGN.md#scheduling)). Setting another interval reschedules the same job; the alert
e-mail adapts by itself at the next run.

```bash
npm run schedule -- 3d
```

Other forms: `7d`, `12h`, `15m`; `npm run schedule -- off` (stop).

Android often starts a new periodic job **right away**: `status` then shows the last run as `RUNNING`. That run is
a real one; wait for it (`tail -f ~/.local/share/whatsapp-to-contacts-photos/run.log`, notification at the end)
before `npm run sync`, which would otherwise stop with `Another run is in progress`.

```bash
npm run schedule -- status
```

Shows the job and its interval, the last run, and an estimate of the next one (last scheduled run + interval:
Android does not give the exact time and may delay it while the phone sleeps). "overdue" means more than one interval
late: check the network, that Termux and Termux:API were not force-stopped, and the end of `run.log`.

Termux does not need to stay open (swiping it away from recent apps is fine). But **Force stop** on Termux or
Termux:API cancels the job: schedule it again. After a reboot, the phone must be unlocked once before
any run can start (Android keeps app data encrypted until then).

A scheduled run writes its output to `~/.local/share/whatsapp-to-contacts-photos/run.log`, between a
"scheduled job started" line and a "scheduled job ended (exit N)" line, and ends with a "Contact photos" notification
(summary of the run). A run cut short (reboot) shows as `INTERRUPTED` in `npm run history`. To follow:

```bash
tail -n 30 ~/.local/share/whatsapp-to-contacts-photos/run.log
```

If a run is ever blocked by `Another run is in progress` while nothing runs, remove the lock:

```bash
rm ~/.local/share/whatsapp-to-contacts-photos/run.lock
```

(A lock left by a reboot during a run is detected and ignored automatically.)

## 3. Development (computer)

Node 24 (`engines` and `engine-strict`, as on the phone; with Homebrew: `brew install node@24`). From the
repository root:

```bash
npm ci && npm ci --prefix termux && npm run hooks
```

`npm run hooks` enables `.githooks/pre-commit`: every commit is refused if a staged file looks like it holds
private data (`scripts/check-secrets.mjs`: web app URL, real phone numbers, e-mail addresses, keys, WhatsApp
credentials, local data files), then scanned by [gitleaks](https://github.com/gitleaks/gitleaks) when it is
installed (`brew install gitleaks`).

```bash
npm run check
```

Lint, private data check and all the tests (Apps Script code against fake Google services, ECDSA verification
against Node's crypto, Termux code; no access to any account): the same as the CI (`.github/workflows/ci.yml`), which also runs
shellcheck and gitleaks on the whole history.

Release: add a section to `CHANGELOG.md`, commit, then tag and push the tag (`git tag v1.2.0 && git push origin v1.2.0`).
Phones move to it with `sh termux/setup.sh update`. A change in `apps-script/` also needs `npm run deploy`.
