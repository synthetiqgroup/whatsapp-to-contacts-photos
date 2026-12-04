// Run history ("journal" in the docs): one entry per run, encrypted like the WhatsApp session.
// Used to compare with the "last active" time WhatsApp shows for the linked device.
// (Not named journal.js: `journal*` is ignored by .gitignore, for the data file.)
import { join } from 'node:path';
import { dataDir, readEncrypted, writeEncrypted } from './storage.js';

const AAD = 'wcp-history-v1';
const MAX_ENTRIES = 500;

export function historyPath(dir = dataDir()) {
  return join(dir, 'history.enc');
}

export async function readHistory(key, path = historyPath()) {
  const plain = await readEncrypted(path, key, AAD);
  return plain ? JSON.parse(plain.toString('utf8')) : [];
}

export async function appendHistory(key, entry, path = historyPath()) {
  const entries = [...(await readHistory(key, path)), entry].slice(-MAX_ENTRIES);
  await writeEncrypted(path, key, Buffer.from(JSON.stringify(entries)), AAD);
}

/** One line per entry, for the terminal and the notification. */
export function formatEntry(e) {
  const when = new Date(e.start).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' });
  const secs = Math.round((new Date(e.end) - new Date(e.start)) / 1000);
  const c = e.counts || {};
  const what = e.mode === 'dry-run'
    ? `simulation: ${c.planned ?? 0} to write`
    : `${c.set ?? 0} set, ${c.updated ?? 0} updated, ${c.failed ?? 0} failed` +
      (c.skippedByLimit ? `, ${c.skippedByLimit} left (limit)` : '');
  return `${when} ${e.trigger} ${e.ok ? 'OK' : 'ERROR'} (${secs} s) ${what}` +
    (e.error ? ` — ${e.error}` : '') + (e.warning ? ` — WARNING: ${e.warning}` : '');
}
