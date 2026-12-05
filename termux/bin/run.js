#!/usr/bin/env node
// One run: sets the WhatsApp profile photos in Google Contacts (rules: docs/DESIGN.md).
// Usage: npm run sync [-- --dry-run] [-- --limit 5] [-- --scheduled]
//   --dry-run    decide everything, write nothing in Google Contacts
//   --limit N    at most N photo writes
//   --scheduled  started by termux-job-scheduler: noted as such and ends with a notification
// Never prints phone numbers (only counts and Google resource names).
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { useEncryptedAuthState } from '../src/auth-state.js';
import { readConfig, webAppUrl } from '../src/config.js';
import { deriveSessionKey } from '../src/crypto.js';
import { callWebApp } from '../src/google.js';
import { formatEntry, markInterrupted, saveEntry } from '../src/history.js';
import { nodeVersionWarning, runtimeVersions } from '../src/runtime.js';
import { acquireLock, ensureDataDir } from '../src/storage.js';
import { downloadPhoto, runSync } from '../src/sync.js';
import { close, connect, createLogger, fetchProfilePhoto, lookupNumbers } from '../src/whatsapp.js';

const { values: opts } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    limit: { type: 'string' },
    scheduled: { type: 'boolean', default: false },
  },
});
const limit = opts.limit === undefined ? Infinity : Number(opts.limit);
if (!(limit > 0) || (limit !== Infinity && !Number.isInteger(limit))) {
  console.error('--limit must be a positive integer');
  process.exit(2);
}

const log = (line) => console.log(`${new Date().toISOString()} ${line}`);
const entry = {
  id: `${Date.now()}-${process.pid}`,
  start: new Date().toISOString(),
  trigger: opts.scheduled ? 'scheduled' : 'manual',
  mode: opts['dry-run'] ? 'dry-run' : 'run',
  limit: limit === Infinity ? null : limit,
  versions: runtimeVersions(),
};
const versionWarning = nodeVersionWarning();
if (versionWarning) {
  entry.warning = versionWarning;
  log(`Warning: ${versionWarning}`);
}

// Recorded at the start, then again at the end: a run cut short still shows in the history.
const record = () => (key ? saveEntry(key, entry).catch((err) => log(`Could not write the history: ${err.message}`)) : null);
let key;
let release;
let url;
try {
  await ensureDataDir();
  key = await deriveSessionKey();
  await record();
  release = await acquireLock();
  if (await markInterrupted(key, entry.id)) log('An earlier run had been cut short (marked as interrupted in the history)');
  url = await webAppUrl();
  const auth = await useEncryptedAuthState(key);
  const logger = createLogger();

  const result = await runSync({
    listContacts: () => callWebApp(url, 'list'), // { contacts, settings }
    openWhatsApp: async () => {
      const sock = await connect(auth, logger);
      return {
        lookup: (numbers) => lookupNumbers(sock, numbers),
        fetchPhoto: (jid) => fetchProfilePhoto(sock, jid),
        close: async () => { await close(sock); await auth.flush(); },
      };
    },
    download: (photoUrl) => downloadPhoto(photoUrl),
    // Up to 5 photos × 3 People API writes, with Apps Script's retries: allow more than one call's timeout.
    setPhotos: async (items) => (await callWebApp(url, 'setPhotos', { items }, { timeoutMs: 5.5 * 60_000 })).results,
    removePhotos: async (items) => (await callWebApp(url, 'removePhotos', { items }, { timeoutMs: 5.5 * 60_000 })).results,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    log,
  }, { dryRun: opts['dry-run'], limit });

  entry.counts = { ...result.counts, planned: result.planned?.length };
  entry.ok = result.counts.failed === 0;
  if (result.planned) {
    const byAction = {};
    for (const p of result.planned) byAction[p.action] = (byAction[p.action] || 0) + 1;
    log(`Dry run, nothing written: ${JSON.stringify(byAction)}`);
  }
  log(`Done: ${JSON.stringify(result.counts)}`);
  process.exitCode = entry.ok ? 0 : 3;
} catch (err) {
  entry.ok = false;
  entry.error = err.message;
  if (err.counts) entry.counts = err.counts;
  log(`Run failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  entry.end = new Date().toISOString();
  await record();
  if (release) await release();
}

// Dead man's switch (apps-script/Heartbeat.gs): Google e-mails the owner after days without a
// completed run. "ok" means the run went to the end; a few failed photos are reported, not alarmed.
if (url && !opts['dry-run']) {
  const { scheduleIntervalMs } = await readConfig().catch(() => ({}));
  await callWebApp(url, 'reportRun', {
    ok: !entry.error,
    ...entry.counts,
    error: entry.error,
    intervalMs: scheduleIntervalMs, // the alert waits 2 intervals + 1 day
  }, { timeoutMs: 30_000 }).catch((err) => log(`Could not report the run to Google: ${err.message}`));
}

if (opts.scheduled) await notify(formatEntry(entry));
process.exit(process.exitCode ?? 0);

/** Best effort: a missing Termux:API must not turn a good run into a failure. */
function notify(text) {
  return new Promise((resolve) => {
    const child = spawn('termux-notification', ['--id', 'wcp-run', '--title', 'Contact photos', '--content', text], { stdio: 'ignore' });
    const timer = setTimeout(() => { child.kill(); resolve(); }, 15_000);
    child.on('error', () => { clearTimeout(timer); resolve(); });
    child.on('close', () => { clearTimeout(timer); resolve(); });
  });
}
