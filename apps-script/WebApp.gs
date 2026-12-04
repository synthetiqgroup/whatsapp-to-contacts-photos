/**
 * Web app entry point. Deployed "execute as me", access "anyone": Google does not
 * authenticate the caller, so every request must be signed by the phone's keystore key.
 *
 * Request body (JSON):  { "msg": "<JSON string>", "sig": "<base64 DER ECDSA P-256 signature of msg>" }
 * msg:                  { "v": 1, "ts": <ms since epoch>, "nonce": "<random>", "action": "...", "params": {...} }
 * Response (JSON):      { "ok": true, "result": ... }  or  { "ok": false, "error": "..." }
 *
 * Rejected: bad signature, timestamp outside ±5 min, nonce already seen (replay).
 * The public key is the script property SIGNING_PUBLIC_KEY: {"x":"<hex>","y":"<hex>"}.
 */

const SIGNING_KEY_PROPERTY = 'SIGNING_PUBLIC_KEY';
const REQUEST_WINDOW_MS = 5 * 60 * 1000;
const NONCE_TTL_SECONDS = 15 * 60; // longer than the window, so a nonce cannot be replayed inside it
const NONCE_RE = /^[A-Za-z0-9_-]{16,64}$/;
const MAX_BODY_LENGTH = 6 * 1024 * 1024;
const LOCK_WAIT_MS = 30 * 1000;

function doPost(e) {
  // One request at a time: no concurrent writes to the same contact, no nonce race.
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) return jsonResponse_({ ok: false, error: 'busy' });
  try {
    let request;
    try {
      request = verifyRequest_(e && e.postData ? e.postData.contents : null, Date.now());
    } catch (err) {
      console.warn('Rejected request: %s', errorMessage_(err));
      return jsonResponse_({ ok: false, error: 'unauthorized' }); // no detail for unauthenticated callers
    }
    try {
      return jsonResponse_({ ok: true, result: handle_(request.action, request.params || {}) });
    } catch (err) {
      console.error('Action %s failed: %s', request.action, errorMessage_(err));
      return jsonResponse_({ ok: false, error: errorMessage_(err) });
    }
  } finally {
    lock.releaseLock();
  }
}

function doGet() {
  return jsonResponse_({ ok: false, error: 'unauthorized' });
}

/** The verified request message. Throws with the reason when the request must be rejected. */
function verifyRequest_(body, now) {
  if (typeof body !== 'string' || body.length === 0) throw new Error('empty body');
  if (body.length > MAX_BODY_LENGTH) throw new Error('body too large');
  let envelope;
  try {
    envelope = JSON.parse(body);
  } catch (err) {
    throw new Error('body is not JSON', { cause: err });
  }
  if (!envelope || typeof envelope.msg !== 'string' || typeof envelope.sig !== 'string') {
    throw new Error('missing msg or sig');
  }

  // Signature first: nothing from msg is trusted before it is checked.
  if (!p256Verify_(signingPublicKey_(), envelope.msg, envelope.sig)) throw new Error('bad signature');

  const msg = JSON.parse(envelope.msg);
  if (!msg || msg.v !== 1) throw new Error('unsupported version');
  if (typeof msg.ts !== 'number' || Math.abs(now - msg.ts) > REQUEST_WINDOW_MS) throw new Error('timestamp outside window');
  if (typeof msg.nonce !== 'string' || !NONCE_RE.test(msg.nonce)) throw new Error('bad nonce');
  if (typeof msg.action !== 'string') throw new Error('missing action');

  const cache = CacheService.getScriptCache();
  const nonceKey = 'nonce:' + msg.nonce;
  if (cache.get(nonceKey)) throw new Error('replayed nonce');
  cache.put(nonceKey, '1', NONCE_TTL_SECONDS);
  return msg;
}

function signingPublicKey_() {
  const raw = PropertiesService.getScriptProperties().getProperty(SIGNING_KEY_PROPERTY);
  if (!raw) throw new Error('script property ' + SIGNING_KEY_PROPERTY + ' is not set');
  return JSON.parse(raw);
}

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
