#!/usr/bin/env node
// Prints the public part of the keystore key `wcp-sign`, in the format expected by the
// Apps Script property SIGNING_PUBLIC_KEY. The private key never leaves the keystore.
// Usage: npm run public-key
import { execFileSync } from 'node:child_process';
import { SIGN_KEY_ALIAS } from '../src/keystore.js';

const keys = JSON.parse(execFileSync('termux-keystore', ['list', '-d'], { encoding: 'utf8', timeout: 30_000 }));
const key = keys.find((k) => k.alias === SIGN_KEY_ALIAS);
if (!key || key.algorithm !== 'EC' || !key.x || !key.y) {
  console.error(`No EC key "${SIGN_KEY_ALIAS}" in the keystore: see docs/INSTALL.md, section 2.4`);
  process.exit(1);
}
const pad = (h) => h.padStart(64, '0');
console.log(JSON.stringify({ x: pad(key.x), y: pad(key.y) }));
