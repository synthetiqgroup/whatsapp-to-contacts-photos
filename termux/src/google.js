// Client of the Apps Script web app: every request is signed by the keystore key `wcp-sign`.
// Protocol: see apps-script/WebApp.gs.
import { randomBytes } from 'node:crypto';
import { keystoreSign, SIGN_KEY_ALIAS } from './keystore.js';

// Apps Script retries People API quota errors for up to ~75 s inside one request.
const DEFAULT_TIMEOUT_MS = 3 * 60_000;
const WEB_APP_URL_RE = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/;

export function isWebAppUrl(url) {
  return WEB_APP_URL_RE.test(String(url));
}

/** Signed request body for `action`. */
export async function signedBody(action, params, { sign = keystoreSign, now = Date.now() } = {}) {
  const msg = JSON.stringify({ v: 1, ts: now, nonce: randomBytes(18).toString('base64url'), action, params });
  const sig = await sign(SIGN_KEY_ALIAS, 'SHA256withECDSA', Buffer.from(msg, 'utf8'));
  return JSON.stringify({ msg, sig: sig.toString('base64') });
}

/**
 * Calls the web app and returns `result`. Throws on transport errors, non-JSON replies
 * (e.g. a Google error page) and `{ ok: false }` replies.
 */
export async function callWebApp(url, action, params = {}, { sign, fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!isWebAppUrl(url)) throw new Error('Invalid web app URL (expected https://script.google.com/macros/s/…/exec)');
  const body = await signedBody(action, params, { sign });
  // Apps Script answers POST with a 302 to script.googleusercontent.com; fetch follows it (as a GET).
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let reply;
  try {
    reply = JSON.parse(text);
  } catch {
    throw new Error(`Web app returned HTTP ${res.status} and no JSON: ${text.slice(0, 200).replace(/\s+/g, ' ')}`);
  }
  if (!reply.ok) throw new Error(`Web app refused ${action}: ${reply.error}`);
  return reply.result;
}
