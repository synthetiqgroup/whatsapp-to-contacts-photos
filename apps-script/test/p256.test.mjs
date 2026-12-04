// Tests of apps-script/P256.gs against Node's crypto (which plays the Android keystore).
// Run: node --test 'apps-script/test/*.test.mjs'
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import vm from 'node:vm';

const code = readFileSync(new URL('../P256.gs', import.meta.url), 'utf8');

/** Minimal Utilities mock returning signed byte arrays, like Apps Script. */
export const fakeUtilities = {
  DigestAlgorithm: { SHA_256: 'sha256' },
  Charset: { UTF_8: 'utf8' },
  computeDigest: (alg, text, charset) => Array.from(createHash(alg).update(text, charset).digest(), (b) => (b << 24) >> 24),
  base64Decode: (s) => {
    if (!/^[A-Za-z0-9+/=_-]*$/.test(s)) throw new Error('Could not decode string.');
    return Array.from(Buffer.from(s, 'base64'), (b) => (b << 24) >> 24);
  },
};

const ctx = vm.createContext({ Utilities: fakeUtilities });
vm.runInContext(code, ctx);

function newKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const hex = (b64url) => Buffer.from(b64url, 'base64url').toString('hex');
  return { privateKey, pub: { x: hex(jwk.x), y: hex(jwk.y) } };
}
const der = (privateKey, msg) => sign('sha256', Buffer.from(msg, 'utf8'), privateKey).toString('base64');

test('accepts valid signatures (many keys and messages, unicode included)', () => {
  for (let k = 0; k < 10; k++) {
    const { privateKey, pub } = newKey();
    for (const msg of ['', 'test', '{"v":1,"action":"list"}', 'é😀'.repeat(50), 'x'.repeat(100000)]) {
      assert.equal(ctx.p256Verify_(pub, msg, der(privateKey, msg)), true, `key ${k}, msg length ${msg.length}`);
    }
  }
});

test('accepts the real phone signatures (wcp-sign, 2026-12-04)', () => {
  const pub = {
    x: '98832bd97b461dddd0e5ab52f528fc2f4c0dfa5901b3a20f5067d7ee43071fb4',
    y: '2aaeb20ea4767fa4d6ee2e910c5b2b0f3438d5ccb28f9aae7737226e887b28f8',
  };
  assert.equal(ctx.p256Verify_(pub, 'test', 'MEYCIQDFWsESDMtUgfNg8p/2cV//z1BIkQ0eG871enSYmmXtggIhAPT8GqM/VpCt3hGfF68uUcZMVOEJmqiid3fv0nx0A5xd'), true);
  assert.equal(ctx.p256Verify_(pub, 'test', 'MEUCIBKZZQ1+FaMOJ29+VdejU72m4nNQfCZ2U0W4Vp1b4OeXAiEAsGN9ieDezD/yMoPaBCJSLhj12I3W7qb1hblmaYqPa8U='), true);
  assert.equal(ctx.p256Verify_(pub, 'tesT', 'MEUCIBKZZQ1+FaMOJ29+VdejU72m4nNQfCZ2U0W4Vp1b4OeXAiEAsGN9ieDezD/yMoPaBCJSLhj12I3W7qb1hblmaYqPa8U='), false);
});

test('rejects wrong message, wrong key, tampered signature', () => {
  const a = newKey();
  const b = newKey();
  const sig = der(a.privateKey, 'hello');
  assert.equal(ctx.p256Verify_(a.pub, 'hellp', sig), false);
  assert.equal(ctx.p256Verify_(b.pub, 'hello', sig), false);
  const bytes = Buffer.from(sig, 'base64');
  for (let i = 0; i < bytes.length; i++) {
    const t = Buffer.from(bytes);
    t[i] ^= 0x01;
    assert.equal(ctx.p256Verify_(a.pub, 'hello', t.toString('base64')), false, `flipped byte ${i}`);
  }
});

test('rejects malformed or out-of-range signatures without throwing', () => {
  const { pub } = newKey();
  const n = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
  const int = (v) => {
    let h = v.toString(16);
    if (h.length % 2) h = '0' + h;
    let buf = Buffer.from(h, 'hex');
    if (buf[0] & 0x80) buf = Buffer.concat([Buffer.from([0]), buf]);
    return Buffer.concat([Buffer.from([0x02, buf.length]), buf]);
  };
  const seq = (r, s) => {
    const body = Buffer.concat([int(r), int(s)]);
    return Buffer.concat([Buffer.from([0x30, body.length]), body]).toString('base64');
  };
  for (const [r, s] of [[0n, 1n], [1n, 0n], [n, 1n], [1n, n], [n + 5n, 7n]]) {
    assert.equal(ctx.p256Verify_(pub, 'm', seq(r, s)), false, `r=${r} s=${s}`);
  }
  for (const bad of ['', 'not base64!', 'AAAA', Buffer.from([0x30, 0x02, 0x02, 0x00]).toString('base64')]) {
    assert.equal(ctx.p256Verify_(pub, 'm', bad), false, JSON.stringify(bad));
  }
  // Trailing garbage after a valid signature.
  const { privateKey, pub: pub2 } = newKey();
  const good = Buffer.from(der(privateKey, 'm'), 'base64');
  assert.equal(ctx.p256Verify_(pub2, 'm', Buffer.concat([good, Buffer.from([0])]).toString('base64')), false);
  // Raw r||s (64 bytes, not DER) is refused.
  assert.equal(ctx.p256Verify_(pub2, 'm', sign('sha256', Buffer.from('m'), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64')), false);
});

test('rejects invalid public keys', () => {
  const { privateKey, pub } = newKey();
  const sig = der(privateKey, 'm');
  assert.equal(ctx.p256Verify_({ x: pub.x, y: pub.x }, 'm', sig), false, 'point not on curve');
  assert.equal(ctx.p256Verify_({ x: 'zz', y: pub.y }, 'm', sig), false);
  assert.equal(ctx.p256Verify_(null, 'm', sig), false);
  assert.throws(() => ctx.p256PublicKey_({ x: 'ff'.repeat(32), y: '01' }), /out of range|not on/);
});
