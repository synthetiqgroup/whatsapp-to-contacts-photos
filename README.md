# whatsapp-to-contacts-photos

[![CI](https://github.com/synthetiqgroup/whatsapp-to-contacts-photos/actions/workflows/ci.yml/badge.svg)](https://github.com/synthetiqgroup/whatsapp-to-contacts-photos/actions/workflows/ci.yml)

Puts your contacts' WhatsApp profile photos into Google Contacts, when they have one and you have not
assigned them a photo yourself. Runs on your own Android phone (Termux) and your own Google account
(Apps Script), with no third-party service and no server: nothing leaves your phone and your account.

- Never touches a photo you set yourself; a photo it set can be removed in one go (rollback).
- Replaces the photo a person put on their own Google account, unless you set `REPLACE_GOOGLE_PROFILE_PHOTOS` to `false`.
- Runs on its own at the interval you choose (every 3 days by default), survives reboots; e-mails you if runs stop.
- Requests to your Google account are signed by a key that never leaves the phone's hardware keystore;
  the WhatsApp session is encrypted with a key from the same keystore.

## Documentation

- [docs/DESIGN.md](docs/DESIGN.md) — design, business rules, security, decisions
- [docs/INSTALL.md](docs/INSTALL.md) — installation (Google account, then the phone with one script)
- [docs/OPERATIONS.md](docs/OPERATIONS.md) — day-to-day operations and incidents
- [docs/LEGACY_NUMBERS.md](docs/LEGACY_NUMBERS.md) — renumbered countries (former WhatsApp numbers), and how to add yours
- [CHANGELOG.md](CHANGELOG.md) — releases

## Disclaimer

This project uses [Baileys](https://github.com/WhiskeySockets/Baileys), an **unofficial** WhatsApp Web client.
Using an unofficial client is against WhatsApp's terms of service and may get the account banned. The project
keeps the footprint small (one run every few days, read-only, spaced requests, never sends a message), but the risk
is yours. It is not affiliated with, endorsed by or supported by WhatsApp, Meta or Google.

It reads the phone numbers of your Google contacts and the WhatsApp profile photos they can see; use it only on
your own accounts.

## Status

In daily use on one phone and one Google account. Requires Android, Termux and Termux:API from F-Droid, and
Node 24.

## License

[MIT](LICENSE)
