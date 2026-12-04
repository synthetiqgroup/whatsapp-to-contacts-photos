#!/usr/bin/env node
// Shows the last runs (encrypted history). Usage: npm run history [-- 50]
import { deriveSessionKey } from '../src/crypto.js';
import { formatEntry, readHistory } from '../src/history.js';

const count = Number(process.argv[2] || 20);
try {
  const entries = await readHistory(await deriveSessionKey());
  if (entries.length === 0) console.log('No run yet.');
  for (const e of entries.slice(-count)) console.log(formatEntry(e));
} catch (err) {
  console.error('Cannot read the history:', err.message);
  process.exitCode = 1;
}
