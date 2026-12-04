#!/usr/bin/env node
// Links this phone's Termux as a WhatsApp device, with a pairing code (no QR).
// Usage: npm run pair -- +33612345678
import { spawnSync } from 'node:child_process';
import { DisconnectReason } from 'baileys';
import { isPaired, useEncryptedAuthState } from '../src/auth-state.js';
import { deriveSessionKey } from '../src/crypto.js';
import { acquireLock, ensureDataDir } from '../src/storage.js';
import { BROWSER, close, createLogger, createSocket, disconnectCode, waitForConnection } from '../src/whatsapp.js';

const PAIRING_TIMEOUT_MS = 5 * 60_000;
const INITIAL_SYNC_MS = 20_000; // let WhatsApp push the first keys/app state before closing

const args = process.argv.slice(2);
const number = args.find((a) => a.startsWith('+'));

if (!number || !/^\+[1-9]\d{7,14}$/.test(number)) {
  console.error('Usage: npm run pair -- +33612345678   (your own WhatsApp number, international format)');
  process.exit(2);
}

const release = await acquireLock(await ensureDataDir());
let sock;
try {
  console.log('Deriving the session encryption key from the Android keystore…');
  const key = await deriveSessionKey({ checkDeterminism: true });

  const existing = await useEncryptedAuthState(key);
  if (isPaired(existing.state.creds)) {
    throw new Error('A paired session already exists. To pair again, unlink the old device in WhatsApp and delete the session file (see docs/INSTALL.md).');
  }
  // Leftovers of an interrupted pairing are useless (and would make Baileys try to log in).
  const auth = await useEncryptedAuthState(key, { fresh: true });

  const logger = createLogger();
  const digits = number.slice(1);
  const deadline = Date.now() + PAIRING_TIMEOUT_MS;

  // The first socket shows the pairing code; after the code is entered WhatsApp closes it
  // with "restart required", and a second socket opens with the new credentials.
  for (let attempt = 0; ; attempt++) {
    sock = createSocket(auth, logger);
    if (!isPaired(auth.state.creds)) {
      let requested = false;
      sock.ev.on('connection.update', async ({ qr }) => {
        if (!qr || requested) return;
        requested = true;
        try {
          const code = await sock.requestPairingCode(digits);
          showCode(code);
        } catch (err) {
          console.error('Could not get a pairing code:', err.message);
        }
      });
    }
    try {
      await waitForConnection(sock, Math.max(1_000, deadline - Date.now()));
      break;
    } catch (err) {
      await close(sock);
      if (disconnectCode(err) === DisconnectReason.restartRequired && attempt < 3) continue;
      throw err;
    }
  }

  console.log(`\nPaired as ${auth.state.creds.me?.id}. Waiting ${INITIAL_SYNC_MS / 1000} s for the initial sync…`);
  await new Promise((r) => setTimeout(r, INITIAL_SYNC_MS));
  await close(sock);
  await auth.flush();
  console.log('Session saved (encrypted). Check WhatsApp → Linked devices: the device name shown there should be noted in docs/DESIGN.md.');
  process.exitCode = 0;
} catch (err) {
  if (sock) await close(sock);
  console.error('Pairing failed:', err.message);
  process.exitCode = 1;
} finally {
  await release();
}
// Baileys keeps timers alive after the socket is closed.
process.exit(process.exitCode ?? 0);

function showCode(code) {
  const pretty = code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
  console.log(`\nPairing code: ${pretty}`);
  console.log(`WhatsApp → Linked devices → Link a device → Link with phone number instead → enter the code.`);
  console.log(`(The request comes from "${BROWSER[1]} (${BROWSER[0]})".)\n`);
  // Also as a notification, handy when switching to WhatsApp on the same phone.
  spawnSync('termux-notification', ['--id', 'wcp-pairing', '--title', 'WhatsApp pairing code', '--content', pretty], { timeout: 10_000 });
}
