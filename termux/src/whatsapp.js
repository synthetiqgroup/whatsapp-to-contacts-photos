// WhatsApp side (Baileys 7): socket, connection, number lookup and profile photos.
import makeWASocket, { Browsers, DisconnectReason, getBinaryNodeChild } from 'baileys';
import pino from 'pino';
import { isPaired } from './auth-state.js';

// Device identity sent to WhatsApp. The pairing request shows `${browser[1]} (${browser[0]})`.
// With a custom name ("Termux Contact Photos") WhatsApp rejected the pairing code on 2026-12-04
// ("Couldn't link device"); the standard Ubuntu/Chrome preset pairs fine (shown as "Google Chrome (Ubuntu)").
// WCP_BROWSER="Name,Chrome,1.0.0" overrides it, for experiments.
export const BROWSER = process.env.WCP_BROWSER
  ? process.env.WCP_BROWSER.split(',').map((s) => s.trim())
  : Browsers.ubuntu('Chrome');

const CONNECT_TIMEOUT_MS = 60_000;
const MAX_RESTARTS = 3;

export function createLogger() {
  return pino({ level: process.env.WCP_LOG_LEVEL || 'warn' }, pino.destination(2));
}

export function createSocket(auth, logger) {
  const sock = makeWASocket({
    auth: auth.state,
    browser: BROWSER,
    logger,
    markOnlineOnConnect: false, // never appear "online" to contacts
    syncFullHistory: false,
  });
  sock.ev.on('creds.update', auth.saveCreds);
  return sock;
}

export function disconnectCode(err) {
  return err?.output?.statusCode;
}

/** Resolves when the connection opens, rejects with the disconnect error when it closes. */
export function waitForConnection(sock, timeoutMs = CONNECT_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const handler = (update) => {
      if (update.connection === 'open') {
        off();
        resolve();
      } else if (update.connection === 'close') {
        off();
        reject(update.lastDisconnect?.error || new Error('WhatsApp connection closed'));
      }
    };
    const timer = setTimeout(() => {
      off();
      reject(new Error(`No WhatsApp connection after ${timeoutMs / 1000} s`));
    }, timeoutMs);
    const off = () => {
      clearTimeout(timer);
      sock.ev.off('connection.update', handler);
    };
    sock.ev.on('connection.update', handler);
  });
}

/**
 * Opens a connection with an existing (paired) session.
 * Follows WhatsApp's "restart required" requests; a revoked session is a clear error.
 */
export async function connect(auth, logger) {
  if (!isPaired(auth.state.creds)) throw new Error('No paired WhatsApp session: run `npm run pair` first');
  for (let restarts = 0; ; restarts++) {
    const sock = createSocket(auth, logger);
    try {
      await waitForConnection(sock);
      return sock;
    } catch (err) {
      await close(sock);
      const code = disconnectCode(err);
      if (code === DisconnectReason.restartRequired && restarts < MAX_RESTARTS) continue;
      if (code === DisconnectReason.loggedOut) {
        throw new Error('WhatsApp session revoked (device unlinked): run `npm run pair` again', { cause: err });
      }
      throw err;
    }
  }
}

/**
 * Closes the socket WITHOUT logging out: the linked device stays registered,
 * and WhatsApp's "last active" shows the time of this run.
 */
export async function close(sock) {
  try {
    await sock.end(undefined);
  } catch {
    // already closed
  }
}

/** Phone numbers (E.164) → WhatsApp JIDs, for the numbers that have an account. */
export async function lookupNumbers(sock, numbers) {
  if (numbers.length === 0) return new Map();
  const results = (await sock.onWhatsApp(...numbers)) || [];
  const found = new Map();
  for (const { jid, exists } of results) {
    if (!exists) continue;
    const digits = jid.split('@')[0].split(':')[0];
    found.set('+' + digits, jid);
  }
  return found;
}

/**
 * Full-size profile photo: { url, id } or null when there is none or it is hidden from me.
 * Baileys only returns the URL; the photo id (changes when the photo changes) is read from
 * WhatsApp's raw reply, captured while Baileys' own request runs.
 */
export async function fetchProfilePhoto(sock, jid, timeoutMs = 15_000) {
  let captured = null;
  const listener = (node) => {
    const picture = getBinaryNodeChild(node, 'picture');
    if (picture?.attrs?.url) captured = picture.attrs;
  };
  sock.ws.on('CB:iq,,picture', listener);
  try {
    const url = await sock.profilePictureUrl(jid, 'image', timeoutMs);
    if (!url) return null;
    const attrs = captured && captured.url === url ? captured : null;
    return { url, id: attrs?.id ?? null, attrs };
  } catch (err) {
    // 404 item-not-found: no photo; 401 not-authorized: hidden from me by privacy settings.
    if (err?.data === 404 || err?.data === 401) return null;
    throw err;
  } finally {
    sock.ws.off('CB:iq,,picture', listener);
  }
}
