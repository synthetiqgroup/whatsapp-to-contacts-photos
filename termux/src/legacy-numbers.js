// Former numbers of renumbered countries (why and how: docs/LEGACY_NUMBERS.md).
//
// When a country lengthens its numbers, a WhatsApp account created before the change often keeps the
// former number, while the contact is saved with the new one: WhatsApp then says the contact has no
// account. For such a number, legacyNumbers() gives the former number(s) to try instead.
// The run tries them only when the current number has no WhatsApp account (src/sync.js).
//
// To add a country, copy the template at the bottom of RULES and fill it in.

/**
 * One rule per renumbering.
 *   country   ISO 3166-1 alpha-2 code, for the logs and the documentation
 *   since     date of the renumbering (YYYY-MM-DD)
 *   source    where the numbering plan is described
 *   match     regular expression on the current number, in E.164 form (+ and digits)
 *   legacy    (currentNumber, match) => former numbers, in E.164 form, most likely first
 */
export const RULES = [
  {
    country: 'CI', // Côte d'Ivoire
    since: '2021-01-31',
    source: 'ARTCI (telecom regulator of Côte d\'Ivoire): 10-digit numbering plan in force on 2021-01-31',
    // Mobile numbers: the operator prefix 01 (Moov), 05 (MTN) or 07 (Orange) was put in front of the
    // former 8 digits. Fixed lines (21, 25, 27 + 8 digits) are left out: WhatsApp on them is rare.
    match: /^\+225(0[157])(\d{8})$/,
    legacy: (number, m) => [`+225${m[2]}`],
  },
  // Template — copy, uncomment, fill in, then add a test in test/legacy-numbers.test.js:
  // {
  //   country: 'XX',
  //   since: 'YYYY-MM-DD',
  //   source: 'regulator, decision or page describing the change',
  //   match: /^\+CCC(new part)(kept digits)$/,
  //   legacy: (number, m) => [`+CCC${m[2]}`],
  // },
];

const E164 = /^\+[1-9]\d{7,14}$/;

/** Former numbers to try for `number` (E.164), or [] when no rule applies. */
export function legacyNumbers(number, rules = RULES) {
  const out = [];
  for (const rule of rules) {
    const m = rule.match.exec(number);
    if (!m) continue;
    for (const old of rule.legacy(number, m)) {
      if (E164.test(old) && old !== number && !out.includes(old)) out.push(old);
    }
  }
  return out;
}
