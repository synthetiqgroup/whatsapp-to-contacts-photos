// Cross tests: requests built by the Termux client (termux/src/google.js) must be accepted by
// apps-script/WebApp.gs, and forged, replayed or stale ones rejected. Node's crypto plays the keystore.
// Run: node --test 'apps-script/test/*.test.mjs'
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import vm from 'node:vm';
import { callWebApp, signedBody } from '../../termux/src/google.js';

const sources = ['Code.gs', 'P256.gs', 'WebApp.gs'].map((f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
const URL_OK = 'https://script.google.com/macros/s/AKfycbTEST_id-123/exec';

function newKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const hex = (b64url) => Buffer.from(b64url, 'base64url').toString('hex');
  // Same contract as keystoreSign(alias, algorithm, data): resolves with a DER signature.
  const signer = async (alias, algorithm, data) => {
    assert.equal(alias, 'wcp-sign');
    assert.equal(algorithm, 'SHA256withECDSA');
    return sign('sha256', data, privateKey);
  };
  return { signer, pub: { x: hex(jwk.x), y: hex(jwk.y) } };
}

const signedBytes = (buf) => Array.from(buf, (b) => (b << 24) >> 24);

/** A fresh Apps Script sandbox whose script property holds `pub`. */
function sandbox(pub) {
  const cache = new Map();
  const logs = [];
  const ctx = vm.createContext({
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' },
      Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, text, charset) => signedBytes(createHash(alg).update(text, charset).digest()),
      base64Decode: (s) => signedBytes(Buffer.from(s, 'base64')),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (k === 'SIGNING_PUBLIC_KEY' && pub ? JSON.stringify(pub) : null),
        getProperties: () => ({}),
      }),
    },
    CacheService: { getScriptCache: () => ({ get: (k) => cache.get(k) ?? null, put: (k, v) => cache.set(k, v) }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (text) => ({ text, setMimeType() { return this; } }),
    },
    console: { log() {}, warn: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')) },
  });
  for (const src of sources) vm.runInContext(src, ctx);
  const post = (body) => JSON.parse(ctx.doPost({ postData: { contents: body } }).text);
  return { ctx, post, logs };
}

/** fetch replacement that hands the request to doPost, as Google would. */
const fetchInto = (box) => async (url, init) => {
  assert.equal(url, URL_OK);
  assert.equal(init.method, 'POST');
  const text = box.ctx.doPost({ postData: { contents: init.body } }).text;
  return { status: 200, text: async () => text };
};

test('a request signed by the client is accepted (ping through callWebApp)', async () => {
  const { signer, pub } = newKey();
  const box = sandbox(pub);
  const result = await callWebApp(URL_OK, 'ping', {}, { sign: signer, fetchImpl: fetchInto(box) });
  assert.equal(result.pong, true);
});

test('unicode params survive signing', async () => {
  const { signer, pub } = newKey();
  const box = sandbox(pub);
  const body = await signedBody('ping', { note: 'é😀 ünïcode' }, { sign: signer });
  assert.equal(box.post(body).ok, true);
});

test('a replayed request is rejected', async () => {
  const { signer, pub } = newKey();
  const box = sandbox(pub);
  const body = await signedBody('ping', {}, { sign: signer });
  assert.equal(box.post(body).ok, true);
  assert.deepEqual(box.post(body), { ok: false, error: 'unauthorized' });
  assert.match(box.logs.at(-1), /replayed nonce/);
});

test('stale or future timestamps are rejected', async () => {
  const { signer, pub } = newKey();
  const box = sandbox(pub);
  for (const offset of [-6 * 60_000, 6 * 60_000]) {
    const body = await signedBody('ping', {}, { sign: signer, now: Date.now() + offset });
    assert.equal(box.post(body).ok, false);
    assert.match(box.logs.at(-1), /timestamp outside window/);
  }
  const body = await signedBody('ping', {}, { sign: signer, now: Date.now() - 4 * 60_000 });
  assert.equal(box.post(body).ok, true);
});

test('another key, a tampered message or a missing property is rejected', async () => {
  const a = newKey();
  const b = newKey();
  const box = sandbox(a.pub);

  assert.equal(box.post(await signedBody('ping', {}, { sign: b.signer })).ok, false);
  assert.match(box.logs.at(-1), /bad signature/);

  const env = JSON.parse(await signedBody('ping', {}, { sign: a.signer }));
  env.msg = env.msg.replace('"ping"', '"list"');
  assert.equal(box.post(JSON.stringify(env)).ok, false);
  assert.match(box.logs.at(-1), /bad signature/);

  const noKey = sandbox(null);
  assert.equal(noKey.post(await signedBody('ping', {}, { sign: a.signer })).ok, false);
  assert.match(noKey.logs.at(-1), /SIGNING_PUBLIC_KEY is not set/);
});

test('malformed bodies are rejected without detail', () => {
  const box = sandbox(newKey().pub);
  for (const body of [undefined, '', 'not json', '{}', '{"msg":1,"sig":"x"}', '{"msg":"{}","sig":"!!"}']) {
    assert.deepEqual(box.post(body), { ok: false, error: 'unauthorized' });
  }
  assert.deepEqual(JSON.parse(box.ctx.doGet().text), { ok: false, error: 'unauthorized' });
});

test('action errors are reported to an authenticated caller', async () => {
  const { signer, pub } = newKey();
  const box = sandbox(pub);
  await assert.rejects(
    callWebApp(URL_OK, 'nope', {}, { sign: signer, fetchImpl: fetchInto(box) }),
    /Web app refused nope: .*nope/,
  );
});

test('client: invalid URL, non-JSON reply', async () => {
  const { signer } = newKey();
  await assert.rejects(callWebApp('https://example.com/exec', 'ping', {}, { sign: signer }), /Invalid web app URL/);
  const html = async () => ({ status: 500, text: async () => '<html>\n<body>Error</body></html>' });
  await assert.rejects(callWebApp(URL_OK, 'ping', {}, { sign: signer, fetchImpl: html }), /HTTP 500 and no JSON: <html> <body>/);
});
