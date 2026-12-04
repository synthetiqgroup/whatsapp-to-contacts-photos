# whatsapp-to-contacts-photos

Puts my contacts' WhatsApp profile photos into Google Contacts, when they have one and I have not
assigned them a photo myself. Runs on my phone (Termux) and my Google account (Apps Script), with no
third-party service.

- Design and decisions: [docs/DESIGN.md](docs/DESIGN.md)
- Installation: [docs/INSTALL.md](docs/INSTALL.md)

## Status

- Apps Script: People API logic validated on the account; signed web app deployed.
- Termux: WhatsApp session paired and encrypted, web app validated from the phone; full run validated
  (66 photos set, rollback tested); periodic scheduling being validated on the phone.
- Left: the `photos` menu.
