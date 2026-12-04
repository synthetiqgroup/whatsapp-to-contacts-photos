// Local tests (Mac or Termux), no WhatsApp and no Android keystore needed.
// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { chmod, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSign, generateKeyPairSync } from 'node:crypto';
import { initAuthCreds } from 'baileys';
import { decrypt, deriveSessionKey, encrypt } from '../src/crypto.js';
import { keystoreSign } from '../src/keystore.js';
import { acquireLock, readEncrypted, writeEncrypted } from '../src/storage.js';
import { isPaired, useEncryptedAuthState } from '../src/auth-state.js';
import { fetchProfilePhoto, lookupNumbers } from '../src/whatsapp.js';

const tmp = () => mkdtemp(join(tmpdir(), 'wcp-test-'));
const KEY = Buffer.alloc(32, 7);

// Deterministic RSA signer standing in for `termux-keystore sign wcp-session SHA256withRSA`.
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const fakeSign = async (alias, algorithm, data) => {
  assert.equal(alias, 'wcp-session');
  assert.equal(algorithm, 'SHA256withRSA');
  return createSign('sha256').update(data).sign(privateKey);
};

test('crypto: round trip, tamper detection, wrong key, wrong AAD', () => {
  const blob = encrypt(KEY, Buffer.from('secret'), 'aad');
  assert.equal(decrypt(KEY, blob, 'aad').toString(), 'secret');
  assert.notDeepEqual(encrypt(KEY, Buffer.from('secret'), 'aad'), blob, 'random IV');
  const tampered = Buffer.from(blob);
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => decrypt(KEY, tampered, 'aad'), /wrong key or corrupted/);
  assert.throws(() => decrypt(Buffer.alloc(32, 8), blob, 'aad'), /wrong key or corrupted/);
  assert.throws(() => decrypt(KEY, blob, 'other'), /wrong key or corrupted/);
  assert.throws(() => decrypt(KEY, Buffer.from('{"plain":"json"}'), 'aad'), /bad header/);
});

test('crypto: session key is stable, 32 bytes, checks determinism and signature size', async () => {
  const a = await deriveSessionKey({ sign: fakeSign, checkDeterminism: true });
  const b = await deriveSessionKey({ sign: fakeSign });
  assert.equal(a.length, 32);
  assert.deepEqual(a, b);
  let n = 0;
  const flaky = async () => Buffer.alloc(256, ++n);
  await assert.rejects(deriveSessionKey({ sign: flaky, checkDeterminism: true }), /not deterministic/);
  await assert.rejects(deriveSessionKey({ sign: async () => Buffer.alloc(72) }), /signature length 72/);
});

test('keystore: passes data on stdin, returns stdout, reports failures', async () => {
  const dir = await tmp();
  const ok = join(dir, 'ok.sh');
  await writeFile(ok, '#!/bin/sh\n[ "$1" = sign ] && [ "$2" = wcp-session ] && [ "$3" = SHA256withRSA ] || exit 9\nprintf "sig:"; cat\n');
  const bad = join(dir, 'bad.sh');
  await writeFile(bad, '#!/bin/sh\necho "no such key" >&2\nexit 1\n');
  const hang = join(dir, 'hang.sh');
  await writeFile(hang, '#!/bin/sh\nsleep 5\n');
  for (const f of [ok, bad, hang]) await chmod(f, 0o755);

  const sig = await keystoreSign('wcp-session', 'SHA256withRSA', Buffer.from('data'), { command: ok });
  assert.equal(sig.toString(), 'sig:data');
  await assert.rejects(keystoreSign('wcp-session', 'SHA256withRSA', Buffer.from('x'), { command: bad }), /exit 1\): no such key/);
  await assert.rejects(keystoreSign('a', 'b', Buffer.from('x'), { command: hang, timeoutMs: 200 }), /timed out/);
  await assert.rejects(keystoreSign('a', 'b', Buffer.from('x'), { command: join(dir, 'missing') }), /Cannot run/);
});

test('storage: encrypted file is atomic, owner-only, never plain text', async () => {
  const dir = await tmp();
  const path = join(dir, 'f.enc');
  assert.equal(await readEncrypted(path, KEY, 'x'), null);
  await writeEncrypted(path, KEY, Buffer.from('hello secret'), 'x');
  assert.equal((await readEncrypted(path, KEY, 'x')).toString(), 'hello secret');
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.ok(!(await readFile(path)).includes('hello'));
});

test('storage: one run at a time, stale lock taken over', async () => {
  const dir = await tmp();
  const release = await acquireLock(dir);
  await assert.rejects(acquireLock(dir), /Another run is in progress/);
  await release();
  const again = await acquireLock(dir);
  await again();
  await writeFile(join(dir, 'run.lock'), '999999'); // old format, pid that does not exist
  const takeover = await acquireLock(dir);
  await takeover();
});

test('storage: a lock left by an earlier boot is taken over, even if its pid is alive', async () => {
  const dir = await tmp();
  const alive = process.ppid; // a live process that is not this one
  await writeFile(join(dir, 'run.lock'), JSON.stringify({ pid: alive, boot: 'boot-1' }));
  await assert.rejects(acquireLock(dir, { boot: async () => 'boot-1' }), /Another run is in progress/);
  const release = await acquireLock(dir, { boot: async () => 'boot-2' });
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'run.lock'), 'utf8')), { pid: process.pid, boot: 'boot-2' });
  await release();

  // Boot time fallback: same boot within a minute (clock adjustments), another boot beyond.
  await writeFile(join(dir, 'run.lock'), JSON.stringify({ pid: alive, boot: 1_000_000 }));
  await assert.rejects(acquireLock(dir, { boot: async () => 1_030_000 }), /Another run is in progress/);
  await (await acquireLock(dir, { boot: async () => 1_090_000 }))();

  // Old format with a live pid: still respected.
  await writeFile(join(dir, 'run.lock'), String(alive));
  await assert.rejects(acquireLock(dir), /Another run is in progress/);
});

test('auth state: persists creds and keys (Buffers included), encrypted, deletions applied', async () => {
  const dir = await tmp();
  const path = join(dir, 'session.enc');
  const a = await useEncryptedAuthState(KEY, { path });
  assert.equal(a.exists, false);
  assert.equal(isPaired(a.state.creds), false);
  a.state.creds.me = { id: '33600000000:5@s.whatsapp.net' };
  a.state.creds.account = { details: Buffer.from([1, 2, 3]) };
  await a.saveCreds();
  await a.state.keys.set({ session: { s1: Buffer.from('abc'), s2: Buffer.from('def') }, 'pre-key': { 1: { public: Buffer.from([9]) } } });
  await a.state.keys.set({ session: { s2: null } });
  await a.state.keys.set({ 'app-state-sync-key': { k1: { keyData: Buffer.from([4, 5]) } } });
  await a.flush();

  const raw = await readFile(path);
  assert.ok(!raw.includes('s.whatsapp.net'), 'no clear text on disk');

  const b = await useEncryptedAuthState(KEY, { path });
  assert.equal(b.exists, true);
  assert.equal(isPaired(b.state.creds), true);
  assert.ok(Buffer.isBuffer(b.state.creds.noiseKey.private), 'Buffers revived');
  assert.deepEqual(b.state.creds.noiseKey.private, a.state.creds.noiseKey.private);
  const sessions = await b.state.keys.get('session', ['s1', 's2']);
  assert.deepEqual(sessions.s1, Buffer.from('abc'));
  assert.equal(sessions.s2, undefined);
  const { k1 } = await b.state.keys.get('app-state-sync-key', ['k1']);
  assert.deepEqual(Buffer.from(k1.keyData), Buffer.from([4, 5]));

  await assert.rejects(useEncryptedAuthState(Buffer.alloc(32, 1), { path }), /wrong key or corrupted/);
  const fresh = await useEncryptedAuthState(KEY, { path, fresh: true });
  assert.equal(isPaired(fresh.state.creds), false);
});

test('auth state: concurrent saves are coalesced and the file ends with the latest state', async () => {
  const dir = await tmp();
  const path = join(dir, 'session.enc');
  const a = await useEncryptedAuthState(KEY, { path });
  const writes = [];
  for (let i = 0; i < 20; i++) writes.push(a.state.keys.set({ session: { ['s' + i]: Buffer.from([i]) } }));
  await Promise.all(writes);
  await a.flush();
  const b = await useEncryptedAuthState(KEY, { path });
  const ids = Array.from({ length: 20 }, (_, i) => 's' + i);
  const got = await b.state.keys.get('session', ids);
  assert.ok(ids.every((id, i) => got[id] && got[id][0] === i));
});

test('isPaired: pending pairing code is not a paired session', () => {
  const creds = initAuthCreds();
  assert.equal(isPaired(creds), false);
  creds.me = { id: '33600000000@s.whatsapp.net', name: '~' }; // set by requestPairingCode
  assert.equal(isPaired(creds), false);
  creds.account = { details: Buffer.alloc(1) }; // set on pair-success
  assert.equal(isPaired(creds), true);
});

/** Fake socket: profilePictureUrl emits the raw reply on ws like Baileys does, then returns the URL. */
function fakeSock(reply) {
  const ws = new EventEmitter();
  return {
    ws,
    profilePictureUrl: async (jid, type) => {
      assert.equal(type, 'image');
      if (reply instanceof Error) throw reply;
      ws.emit('CB:iq,,picture', { tag: 'iq', attrs: { type: 'result' }, content: [{ tag: 'picture', attrs: reply }] });
      return reply.url;
    },
    onWhatsApp: async (...nums) => nums.map((n) => ({ jid: n.slice(1) + '@s.whatsapp.net', exists: n !== '+33600000009' })),
  };
}

test('profile photo: id captured from the raw reply, listener removed', async () => {
  const sock = fakeSock({ id: '1700000000', url: 'https://pps.whatsapp.net/v/x.jpg?oh=1', type: 'image' });
  const photo = await fetchProfilePhoto(sock, '33600000001@s.whatsapp.net');
  assert.equal(photo.id, '1700000000');
  assert.equal(photo.url, 'https://pps.whatsapp.net/v/x.jpg?oh=1');
  assert.equal(sock.ws.listenerCount('CB:iq,,picture'), 0);
});

test('profile photo: no photo (404) and hidden (401) are null, other errors thrown', async () => {
  const err = (code) => Object.assign(new Error('x'), { data: code });
  assert.equal(await fetchProfilePhoto(fakeSock(err(404)), 'j'), null);
  assert.equal(await fetchProfilePhoto(fakeSock(err(401)), 'j'), null);
  await assert.rejects(fetchProfilePhoto(fakeSock(err(500)), 'j'), /x/);
});

test('lookupNumbers: only numbers with an account, keyed by E.164', async () => {
  const found = await lookupNumbers(fakeSock({}), ['+33600000001', '+33600000009']);
  assert.deepEqual([...found.entries()], [['+33600000001', '33600000001@s.whatsapp.net']]);
  assert.equal((await lookupNumbers(fakeSock({}), [])).size, 0);
});
