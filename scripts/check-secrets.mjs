#!/usr/bin/env node
// Refuses files that look like they hold private data: web app URL, real phone numbers, e-mail
// addresses, private keys, serialized WhatsApp credentials, local data files.
// Usage: node scripts/check-secrets.mjs            all tracked files (CI)
//        node scripts/check-secrets.mjs --staged   files staged for commit (pre-commit hook)
// No dependency: runs on the Mac, in CI and in Termux.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const staged = process.argv.includes('--staged');
const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

// Paths that must never be committed, whatever their content.
const FORBIDDEN_PATHS = [
  /\.enc$/, /(^|\/)run\.lock$/, /(^|\/)run\.log$/,
  /(^|\/)\.clasprc\.json$/, /(^|\/)\.clasp\.json$/, /(^|\/)\.env(\..*)?$/, /(^|\/)id_(rsa|ed25519|ecdsa)$/,
  /(^|\/)CLAUDE\.md$/,
];

const CONTENT_RULES = [
  {
    name: 'Apps Script web app URL (keep it out of the repository)',
    re: /script\.google\.com\/macros\/s\/(AKfycb[A-Za-z0-9_-]{30,})\/exec/g,
  },
  { name: 'private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { name: 'serialized WhatsApp credentials', re: /"(noiseKey|signedIdentityKey|advSecretKey|signedPreKey)"\s*:/g },
  {
    name: 'e-mail address',
    re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    allow: (m) => /@(users\.noreply\.github\.com|anthropic\.com|example\.(com|org)|s\.whatsapp\.net)$/i.test(m),
    skip: (file) => /(^|\/)package-lock\.json$/.test(file), // generated: npm maintainers' addresses
  },
  {
    name: 'phone number that does not look fictitious',
    re: /\+[1-9]\d{9,13}\b/g,
    allow: (m) => isFictitiousNumber(m),
  },
];

/** Test numbers: long runs of zeros, one repeated digit, 12345678, or the UK range reserved for fiction. */
export function isFictitiousNumber(number) {
  if (/^\+447700900\d{3}$/.test(number)) return true; // Ofcom: reserved for drama
  const rest = number.replace(/^\+33[67]?/, '');
  return /0{5,}/.test(rest) || /^(\d)\1+$/.test(rest) || rest === '12345678';
}

// This file describes the patterns: skip it.
const SELF = 'scripts/check-secrets.mjs';
const files = (staged
  ? git(['diff', '--cached', '--name-only', '--diff-filter=ACMR'])
  : git(['ls-files'])
).split('\n').filter(Boolean).filter((f) => f !== SELF);

const problems = [];
for (const file of files) {
  if (FORBIDDEN_PATHS.some((re) => re.test(file))) {
    problems.push(`${file}: this file must not be committed`);
    continue;
  }
  let text;
  try {
    text = staged ? git(['show', `:${file}`]) : readFileSync(file, 'utf8');
  } catch {
    continue; // deleted or unreadable
  }
  if (text.includes('\u0000')) continue; // binary
  const lines = text.split('\n');
  for (const rule of CONTENT_RULES) {
    if (rule.skip?.(file)) continue;
    lines.forEach((line, i) => {
      for (const m of line.matchAll(rule.re)) {
        if (rule.allow?.(m[0])) continue;
        problems.push(`${file}:${i + 1}: ${rule.name}`);
      }
    });
  }
}

if (problems.length) {
  console.error('Possible private data, commit refused:\n  ' + problems.join('\n  '));
  console.error('If it is a false positive, make the value obviously fictitious or adjust scripts/check-secrets.mjs.');
  process.exit(1);
}
console.log(`check-secrets: ${files.length} files OK`);
