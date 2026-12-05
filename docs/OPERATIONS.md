# Operations — whatsapp-to-contacts-photos

What to check, and what to do when something goes wrong. Commands are typed in Termux, in
`~/whatsapp-to-contacts-photos/termux`, unless said otherwise. Data directory:
`~/.local/share/whatsapp-to-contacts-photos` (written `$DATA` below).

## Routine

Nothing to do: a run at the chosen interval (3 days by default), a notification after each one, an e-mail if runs
stop.
Now and then, or after a notification with `ERROR` or `WARNING`:

```bash
npm run schedule -- status
```

```bash
npm run history
```

```bash
tail -n 30 ~/.local/share/whatsapp-to-contacts-photos/run.log
```

Once in a while, compare WhatsApp → **Linked devices** → "Google Chrome (Ubuntu)" → last active, with the last run
in `npm run history`. More recent WhatsApp activity than the last run means someone else uses the session:
see [Phone lost or session suspected stolen](#phone-lost-or-session-suspected-stolen).

## Alert e-mail "no successful run for N days"

Sent by `checkHeartbeat` (apps-script/Heartbeat.gs) when no run has gone to the end for 2 intervals + 1 day
(7 days with the default 3-day interval; the e-mail gives the delay).

1. `npm run schedule -- status`. "No scheduled job": a force stop of Termux or Termux:API, or a reinstall, cancelled
   it → `npm run schedule -- 3d`.
2. `npm run history`: the last entries say why runs fail (see the sections below). No entry at all since the
   alert: Android does not start the job → check the network, battery set to **Unrestricted** for Termux and
   Termux:API, and that the phone was unlocked once since its last reboot.
3. Fix, then `npm run sync`: a successful run stops the alerts.

Phone gone for good: [Phone lost](#phone-lost-or-session-suspected-stolen). Stop the alerts on purpose:
`removeHeartbeatTrigger` in the Apps Script editor.

## A photo looks blurry on the phone

Normal, the first time only. The run gives Google the full photo (~640 px): contacts.google.com shows it sharp at
once. The phone's contacts sync first downloads a **thumbnail** for every contact, and the full photo only when it
is needed, usually when you open the contact: open it and wait a few seconds. The full photo then stays cached on
the phone. Only contacts whose photo was just set or changed are concerned. Some phones also fetch full photos
in the background later (Wi-Fi, charging); it depends on the maker. Not a bug, and nothing to fix on the script side.

## A contact has a WhatsApp photo but did not get it

Check, in this order:

- The contact has a photo you set yourself (state `mine`): never touched, by design.
- `REPLACE_GOOGLE_PROFILE_PHOTOS` is `false` and the person has a photo on their Google account: that one is kept.
- The photo is hidden from you in WhatsApp (privacy setting "My contacts" without you, or "Nobody").
- The number saved in Google Contacts is not the one of the WhatsApp account. Typical case: a renumbered country,
  where the account kept the former number. If a rule exists for the country (docs/LEGACY_NUMBERS.md), the run
  already handles it; otherwise add a rule, or add the former number to the contact.
- The number is saved without a country code and the contact is abroad: check `DEFAULT_COUNTRY_CODE`
  (INSTALL, "Script properties"), or save the number with its `+`.

`npm run sync -- --dry-run` shows the counts; `diagnose` in the Apps Script editor shows the numbers it ignores.

## A run is cut short (reboot, empty battery, network lost, Ctrl+C)

Nothing to repair: the next run picks up.

- Nothing is written in Google during the WhatsApp part: WhatsApp is closed before the first photo write.
- The WhatsApp session is saved at each key change, atomically: a cut cannot corrupt it.
- Every photo already set stays, with its marker: the next run counts it `unchanged` and sets the others.
- A batch already sent to Google is finished there, even if the phone dies: Apps Script does not depend on it.
- A photo write cut short between the photo and its marker is completed by the next web app call or the rollback
  (journal, [DESIGN](DESIGN.md#interrupted-writes-journal)).
- The lock left behind is ignored (dead process or earlier boot); the history shows the run as `INTERRUPTED`.
- Network lost: the run stops with an error (`ERROR` in the notification and the history); during the Google part,
  after 3 failed batches in a row.
- No catch-up: the next scheduled run comes one interval later. `npm run sync` runs one at once.

## A run fails

| Message (history, notification, `run.log`) | Cause | Fix |
|---|---|---|
| `Web app refused …: unauthorized` | `SIGNING_PUBLIC_KEY` does not match the phone's `wcp-sign` key, or the phone's clock is more than 5 min off | `npm run public-key`, compare with the script property; set the phone's time to automatic. Details in Apps Script → **Executions** |
| `WhatsApp session revoked (device unlinked)` | Device removed in WhatsApp (by hand, or after ~30 days unused) | [Pair again](INSTALL.md#25-node-project-and-whatsapp-pairing) |
| `Another run is in progress` while nothing runs | Lock left behind | `rm ~/.local/share/whatsapp-to-contacts-photos/run.lock` |
| `termux-keystore sign … timed out` | Termux:API missing, from another source, or killed | Open Termux:API once; reinstall it from F-Droid if needed |
| Quota or `429` / `RESOURCE_EXHAUSTED` errors | People API write quota | Nothing: the next run picks up. If it repeats, schedule less often |
| `WARNING Node …` | Node changed major version | [Upgrade on purpose](INSTALL.md#22-packages), or put the expected version back |
| WhatsApp connection errors on every run, after a WhatsApp update | Protocol change, Baileys outdated | See [Baileys broken](#baileys-broken-by-a-whatsapp-change) |
| `INTERRUPTED` in the history | Run cut short (reboot, kill) | Nothing: the next run picks up |

Details of a Google-side error: Apps Script editor → **Executions** (one line per web app call, with its log).

## Baileys broken by a WhatsApp change

On a computer: check the Baileys releases, raise the exact version in `termux/package.json`, `npm install` in
`termux/` (updates the lock file), `npm run check`, commit, then a release (CHANGELOG + tag). On the phone:

```bash
sh ~/whatsapp-to-contacts-photos/termux/setup.sh update
```

If the new Baileys needs a new pairing, see [Pair again](INSTALL.md#25-node-project-and-whatsapp-pairing).

## WhatsApp account banned or warned

Stop at once (`npm run schedule -- off`), unlink the device in WhatsApp, and do not run again: the risk is described
in [DESIGN.md](DESIGN.md#risk-for-the-whatsapp-account). The photos already set stay; remove them with the
rollback if wanted.

## Undo the photos (rollback)

Apps Script editor → `removeScriptPhotos` → **Run**. Removes only the photos the script set; run it again while the
log shows `remaining` or `failed` above 0. Then stop the schedule (`npm run schedule -- off`), or the next run puts
them back.

## Phone lost or session suspected stolen

The WhatsApp session and the signing key never leave the phone, but whoever holds an unlocked phone holds both.
From another device:

1. **WhatsApp** (main phone) → **Linked devices** → "Google Chrome (Ubuntu)" → **Log out**. The session is now useless.
2. **Apps Script** → **Project Settings** → **Script properties** → delete `SIGNING_PUBLIC_KEY` (or replace it
   with the new phone's key). Every request signed by the old key is now refused.
3. Optional, if the web app URL also leaked: deploy a **new** web app (new URL) and archive the old deployment
   (**Deploy** → **Manage deployments**). Not needed for the key alone: the URL is useless without a signature.
4. The heartbeat e-mail will start after 2 intervals + 1 day; `removeHeartbeatTrigger` if the setup will not be replaced soon.

New phone: [INSTALL § 2.0](INSTALL.md#20-quick-install-one-script). The keys, session and history of the old phone
cannot be moved (hardware keystore): new keys, new pairing, empty history. The photos already in Google Contacts
are recognized by their marker and stay `unchanged`.

## Key rotation

To replace the signing key (suspicion, or by routine) on the same phone:

```bash
termux-keystore delete wcp-sign && termux-keystore generate wcp-sign -a EC -s 256 && npm run public-key
```

Paste the new value into `SIGNING_PUBLIC_KEY` (no redeploy), then `npm run google-check`.

The session key `wcp-session` encrypts the WhatsApp session and the history: replacing it means losing both.

```bash
npm run schedule -- off
```

```bash
rm ~/.local/share/whatsapp-to-contacts-photos/session.enc ~/.local/share/whatsapp-to-contacts-photos/history.enc
```

```bash
termux-keystore delete wcp-session && termux-keystore generate wcp-session -a RSA -s 2048
```

Unlink the old device in WhatsApp, then pair again (`npm run pair -- +<your number>`) and `npm run schedule -- 3d`.

## Update

Code (new release): `sh ~/whatsapp-to-contacts-photos/termux/setup.sh update`. If the release changes
`apps-script/`: on a computer, `npm run deploy -- "vX.Y.Z"`, and if `appsscript.json` asks for new permissions, run
any function once in the editor to grant them right away
([how](INSTALL.md#run-a-function-from-the-editor)).

Termux packages: `pkg upgrade` (Node stays held); Node itself: [INSTALL § 2.2](INSTALL.md#22-packages).

## Reinstall Termux

Uninstalling Termux or clearing its data destroys the keystore keys, the session and the history.
Same as a new phone: [Phone lost](#phone-lost-or-session-suspected-stolen) steps 1 and 2, then
[INSTALL § 2.0](INSTALL.md#20-quick-install-one-script).
