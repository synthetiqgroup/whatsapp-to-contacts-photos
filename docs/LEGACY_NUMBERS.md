# Former numbers of renumbered countries

## Why

Some countries lengthen their phone numbers. Côte d'Ivoire, for example, went from 8 to 10 digits on
2021-01-31: a mobile number got its operator's prefix (`01` Moov, `05` MTN, `07` Orange) in front of its former
8 digits.

The contact is saved in Google Contacts with the **new** number, but a WhatsApp account created before the change
often still uses the **former** one: WhatsApp does not move accounts by itself. Asked about the new number,
WhatsApp answers "no account", and the contact gets no photo although they have one.

## What the run does

For every number of a contact, in the contact's order (business rule 12 in [DESIGN.md](DESIGN.md)):

1. The current number has a WhatsApp account → it is used, as always. Former numbers are not even looked at,
   even if this account has no photo.
2. It has no account, and a rule below knows its former number(s) → they are tried instead, in the order the
   rule gives them.
3. No rule for that number → nothing changes.

Consequences:

- **Transparent**: for a country without a rule, the run behaves exactly as before. No setting.
- **Current account first**: once the person moves their account to the new number, its photo is used at the next
  run (`updated`), and the former number is no longer consulted.
- **No wrong photo**: a rule only applies when the former format no longer exists, so the former number cannot have
  been given to someone else.
- **Cheap**: the former numbers go in the same grouped lookups as the others; a photo request is only made for a
  former number that has an account.
- The marker of the Google contact records the number that gave the photo (here the former one), so change
  detection works as for any other contact.
- The log shows how many former numbers were checked and found (`former numbers (renumbered countries): 3 of 12`),
  and `viaFormerNumber` counts the contacts that got their photo this way (in `Done: {…}` and the history).

Workaround without a rule: add the former number as a second number of the contact in Google Contacts.

## Rules

In [`termux/src/legacy-numbers.js`](../termux/src/legacy-numbers.js):

| Country | Since | Current number | Former number tried |
|---|---|---|---|
| Côte d'Ivoire (`CI`) | 2021-01-31 | `+225` `01`/`05`/`07` + 8 digits (mobiles) | `+225` + the same 8 digits |

Fixed lines of Côte d'Ivoire (`21`, `25`, `27`) are left out: WhatsApp on a landline is rare.

## Add a country

1. Check how the renumbering was done, from the regulator or the operators: which numbers changed, and how the
   former number can be rebuilt from the new one. A rule must only cover numbers whose former form **no longer
   exists** (otherwise the former number may belong to someone else today).
2. In `termux/src/legacy-numbers.js`, copy the template at the end of `RULES` and fill it in:

   ```js
   {
     country: 'XX',                    // ISO 3166-1 alpha-2 code
     since: 'YYYY-MM-DD',              // date of the renumbering
     source: 'regulator decision or page describing the change',
     match: /^\+CCC(new part)(kept digits)$/,  // current number, E.164 (+ and digits only)
     legacy: (number, m) => [`+CCC${m[2]}`],   // former number(s), most likely first
   },
   ```

   `match` receives the number as the run sees it: `+`, country code, digits, nothing else. `legacy` gets the
   number and the match, and returns E.164 numbers; invalid ones and duplicates are dropped.
3. Add a test in `termux/test/legacy-numbers.test.js`, with **fictitious** numbers (long runs of zeros, as the
   existing tests do: the pre-commit hook refuses numbers that look real).
4. `npm run check`, add a line to the table above and to `CHANGELOG.md`, then a pull request.

Nothing to deploy on the Apps Script side: the rules only run on the phone.
