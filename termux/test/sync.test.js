// Tests of one run (src/sync.js) with fake Google, WhatsApp and downloads, and of the history file.
// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BATCH_SIZE, checkJpeg, decide, decideProfile, downloadPhoto, MAX_CONSECUTIVE_FAILURES, runSync } from '../src/sync.js';
import { appendHistory, formatEntry, markInterrupted, readHistory, saveEntry } from '../src/history.js';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const A = '+33600000001', B = '+33600000002', C = '+33600000003', D = '+33600000004';

/** WhatsApp fake: `photos` maps number → photo id (null = account without photo); absent = no account. */
function fakeWhatsApp(photos) {
  const wa = { requests: [], lookups: 0, closed: false };
  wa.open = async () => ({
    lookup: async (numbers) => {
      wa.lookups++;
      return new Map(numbers.filter((n) => n in photos).map((n) => [n, n.slice(1) + '@s.whatsapp.net']));
    },
    fetchPhoto: async (jid) => {
      const number = '+' + jid.split('@')[0];
      wa.requests.push(number);
      return photos[number] ? { url: `https://cdn/${photos[number]}`, id: photos[number] } : null;
    },
    close: async () => { wa.closed = true; },
  });
  return wa;
}

function deps(contacts, wa, overrides = {}) {
  const writes = [];
  const lines = [];
  const batches = [];
  return {
    writes, lines, batches,
    listContacts: async () => contacts,
    openWhatsApp: wa.open,
    download: async () => JPEG,
    setPhotos: async (items) => {
      assert.equal(wa.closed, true, 'WhatsApp closed before writing');
      batches.push(items.length);
      writes.push(...items);
      return items.map(() => ({ ok: true }));
    },
    sleep: async () => {},
    log: (l) => lines.push(l),
    ...overrides,
  };
}

const none = { state: 'none' };
const mine = { state: 'mine' };
const script = (waPhotoId, sourceNumber) => ({ state: 'script', waPhotoId, sourceNumber });

test('decide: every row of the cases table', () => {
  const p = { id: '7', number: A };
  assert.equal(decide(none, null), 'no-photo');
  assert.equal(decide(none, p), 'set');
  assert.equal(decide(mine, p), 'mine');
  assert.equal(decide(mine, null), 'mine');
  assert.equal(decide(script('7', A), null), 'keep');
  assert.equal(decide(script('7', A), p), 'unchanged');
  assert.equal(decide(script('6', A), p), 'update');
  assert.equal(decide(script('7', B), p), 'update');
});

test('run: sets, updates, keeps, never touches mine, first number with a photo wins', async () => {
  const contacts = [
    { resourceName: 'people/c1', numbers: [A], photo: none }, // set
    { resourceName: 'people/c2', numbers: [B, C], photo: none }, // B no photo → C
    { resourceName: 'people/c3', numbers: [C], photo: mine }, // never touched, C not asked for it
    { resourceName: 'people/c4', numbers: [A], photo: script('a1', A) }, // unchanged
    { resourceName: 'people/c5', numbers: [D], photo: script('d0', D) }, // D has no photo any more → keep
    { resourceName: 'people/c6', numbers: ['+33699999999'], photo: none }, // not on WhatsApp
    { resourceName: 'people/c7', numbers: [C], photo: script('old', C) }, // id changed → update
  ];
  const wa = fakeWhatsApp({ [A]: 'a1', [B]: null, [C]: 'c1', [D]: null });
  const d = deps(contacts, wa);
  const { counts } = await runSync(d);

  assert.deepEqual(d.writes.map((w) => [w.resourceName, w.waPhotoId, w.sourceNumber]), [
    ['people/c1', 'a1', A], ['people/c2', 'c1', C], ['people/c7', 'c1', C],
  ]);
  assert.equal(d.writes[0].jpegBase64, JPEG.toString('base64'));
  assert.deepEqual(wa.requests.sort(), [A, B, C, D], 'one request per number, even for two contacts');
  assert.equal(counts.set, 2);
  assert.equal(counts.updated, 1);
  assert.equal(counts.unchanged, 1);
  assert.equal(counts.kept, 1);
  assert.equal(counts.noPhoto, 1);
  assert.equal(counts.mine, 1);
  assert.equal(counts.failed, 0);
  assert.ok(!d.lines.join('\n').includes('+336'), 'no phone number in the log');
});

test('run: dry run writes nothing and reports the plan', async () => {
  const wa = fakeWhatsApp({ [A]: 'a1' });
  const d = deps([{ resourceName: 'people/c1', numbers: [A], photo: none }], wa);
  const res = await runSync(d, { dryRun: true });
  assert.deepEqual(d.writes, []);
  assert.deepEqual(res.planned, [{ action: 'set', resourceName: 'people/c1' }]);
  assert.equal(wa.closed, true);
});

test('run: limit, then a second run does the rest, then nothing to do', async () => {
  const db = Array.from({ length: 5 }, (_, i) => ({ resourceName: `people/c${i}`, numbers: [A], photo: none }));
  const wa = fakeWhatsApp({ [A]: 'a1' });
  const apply = (d) => async (items) => items.map((p) => {
    d.writes.push(p);
    db.find((c) => c.resourceName === p.resourceName).photo = script(p.waPhotoId, p.sourceNumber);
    return { ok: true };
  });
  let d = deps(db, wa);
  d.setPhotos = apply(d);
  let { counts } = await runSync(d, { limit: 2 });
  assert.equal(counts.set, 2);
  assert.equal(counts.skippedByLimit, 3);

  d = deps(db, wa);
  d.setPhotos = apply(d);
  ({ counts } = await runSync(d));
  assert.equal(counts.set, 3);
  assert.equal(counts.unchanged, 2);

  d = deps(db, wa);
  ({ counts } = await runSync(d));
  assert.deepEqual(d.writes, [], 'idempotent: nothing written');
  assert.equal(counts.unchanged, 5);
});

test('run: one failure does not stop the others; several in a row stop the run', async () => {
  const contacts = Array.from({ length: 6 }, (_, i) => ({ resourceName: `people/c${i}`, numbers: [A], photo: none }));
  const wa = fakeWhatsApp({ [A]: 'a1' });
  let d = deps(contacts, wa, {
    setPhotos: async (items) => items.map((p) => (p.resourceName === 'people/c1' ? { ok: false, error: 'boom' } : { ok: true })),
  });
  let { counts } = await runSync(d);
  assert.equal(counts.failed, 1);
  assert.equal(counts.set, 5);
  assert.match(d.lines.join('\n'), /Failed for people\/c1: boom/);

  d = deps(contacts, wa, { setPhotos: async () => { throw new Error('busy'); } });
  await assert.rejects(runSync(d), (err) => {
    assert.match(err.message, new RegExp(`${MAX_CONSECUTIVE_FAILURES} failures in a row`));
    assert.equal(err.counts.failed, MAX_CONSECUTIVE_FAILURES);
    return true;
  });
});

test('run: photos are sent in batches, a failed download does not block its batch', async () => {
  const contacts = Array.from({ length: 12 }, (_, i) => ({ resourceName: `people/c${i}`, numbers: [A], photo: none }));
  const wa = fakeWhatsApp({ [A]: 'a1' });
  let downloads = 0;
  const d = deps(contacts, wa, {
    download: async () => (++downloads === 2 ? Buffer.from('<html>') : JPEG),
  });
  const { counts } = await runSync(d);
  assert.deepEqual(d.batches, [BATCH_SIZE - 1, BATCH_SIZE, 2]);
  assert.equal(counts.set, 11);
  assert.equal(counts.failed, 1);
  assert.match(d.lines.join('\n'), /Failed for people\/c1: Downloaded photo is not a JPEG/);
});

test('run: big photos are split into several requests', async () => {
  const big = Buffer.concat([JPEG, Buffer.alloc(1.5 * 1024 * 1024)]); // ~2 MB of base64 each
  const contacts = Array.from({ length: 3 }, (_, i) => ({ resourceName: `people/c${i}`, numbers: [A], photo: none }));
  const d = deps(contacts, fakeWhatsApp({ [A]: 'a1' }), { download: async () => big });
  await runSync(d);
  assert.deepEqual(d.batches, [2, 1]);
});

test('run: WhatsApp is closed even when it fails', async () => {
  const wa = fakeWhatsApp({ [A]: 'a1' });
  const open = wa.open;
  wa.open = async () => ({ ...(await open()), fetchPhoto: async () => { throw new Error('ws closed'); } });
  const d = deps([{ resourceName: 'people/c1', numbers: [A], photo: none }], wa);
  await assert.rejects(runSync(d), /ws closed/);
  assert.equal(wa.closed, true);
});

test('run: a photo without id is ignored, lookups are batched', async () => {
  const numbers = Array.from({ length: 120 }, (_, i) => `+336${String(i).padStart(8, '0')}`);
  const photos = Object.fromEntries(numbers.map((n) => [n, null]));
  const wa = fakeWhatsApp(photos);
  const open = wa.open;
  wa.open = async () => ({ ...(await open()), fetchPhoto: async () => ({ url: 'https://cdn/x', id: null }) });
  const d = deps([{ resourceName: 'people/c1', numbers, photo: none }], wa);
  const { counts } = await runSync(d);
  assert.equal(wa.lookups, 3);
  assert.equal(counts.noPhoto, 1);
  assert.deepEqual(d.writes, []);
});

test('checkJpeg and downloadPhoto', async () => {
  assert.equal(checkJpeg(JPEG), JPEG);
  assert.throws(() => checkJpeg(Buffer.from('<html>')), /not a JPEG/);
  let calls = 0;
  const flaky = async () => {
    calls++;
    if (calls === 1) throw new Error('reset');
    return { ok: true, arrayBuffer: async () => JPEG };
  };
  assert.deepEqual(await downloadPhoto('https://cdn/x', { fetchImpl: flaky }), JPEG);
  await assert.rejects(downloadPhoto('https://cdn/x', { fetchImpl: async () => ({ ok: false, status: 403 }) }), /HTTP 403/);
});

test('history: encrypted, appended, formatted', async () => {
  const path = join(await mkdtemp(join(tmpdir(), 'wcp-test-')), 'history.enc');
  const key = Buffer.alloc(32, 3);
  assert.deepEqual(await readHistory(key, path), []);
  const entry = {
    start: '2026-12-05T10:00:00.000Z', end: '2026-12-05T10:03:20.000Z', trigger: 'scheduled', mode: 'run',
    ok: true, counts: { set: 4, updated: 1, failed: 0 },
  };
  await appendHistory(key, entry, path);
  await appendHistory(key, { ...entry, mode: 'dry-run', counts: { planned: 9 } }, path);
  const entries = await readHistory(key, path);
  assert.equal(entries.length, 2);
  assert.match(formatEntry(entries[0]), /scheduled OK \(200 s\) 4 set, 1 updated, 0 failed$/);
  assert.match(formatEntry(entries[1]), /simulation: 9 to write/);
  await assert.rejects(readHistory(Buffer.alloc(32, 4), path), /wrong key or corrupted/);
});

test('runtime: versions recorded, warning only when Node is not the expected major', async () => {
  const { EXPECTED_NODE_MAJOR, nodeVersionWarning, runtimeVersions } = await import('../src/runtime.js');
  const pkg = JSON.parse(await (await import('node:fs/promises')).readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.engines.node, `>=${EXPECTED_NODE_MAJOR} <${EXPECTED_NODE_MAJOR + 1}`, 'engines in line with the check');
  assert.equal(runtimeVersions().baileys, pkg.dependencies.baileys);
  assert.equal(nodeVersionWarning(`${EXPECTED_NODE_MAJOR}.23.9`), null);
  assert.match(nodeVersionWarning('26.1.0'), /Node 26\.1\.0 instead of 24\.x/);
  const line = formatEntry({
    start: '2026-12-05T10:00:00.000Z', end: '2026-12-05T10:00:10.000Z', trigger: 'scheduled', mode: 'run',
    ok: true, counts: {}, warning: nodeVersionWarning('26.1.0'),
  });
  assert.match(line, /OK .* — WARNING: Node 26\.1\.0/);
});

test('history: recorded at start, replaced at end, a run cut short is marked interrupted by the next one', async () => {
  const path = join(await mkdtemp(join(tmpdir(), 'wcp-test-')), 'history.enc');
  const key = Buffer.alloc(32, 5);
  const cut = { id: 'a', start: '2026-12-04T20:10:00.000Z', trigger: 'scheduled', mode: 'run' };
  await saveEntry(key, cut, path); // started, then the phone restarts: no end
  assert.match(formatEntry((await readHistory(key, path))[0]), /scheduled RUNNING/);

  const next = { id: 'b', start: '2026-12-04T20:26:00.000Z', trigger: 'scheduled', mode: 'run' };
  await saveEntry(key, next, path);
  assert.equal(await markInterrupted(key, 'b', path), true);
  assert.equal(await markInterrupted(key, 'b', path), false, 'only once');
  await saveEntry(key, { ...next, end: '2026-12-04T20:32:00.000Z', ok: true, counts: { set: 48 } }, path);

  const entries = await readHistory(key, path);
  assert.equal(entries.length, 2, 'the end replaces the start entry');
  assert.match(formatEntry(entries[0]), /INTERRUPTED/);
  assert.match(formatEntry(entries[1]), /OK \(360 s\) 48 set/);
});

// Former numbers of renumbered countries (rule 12). Fictitious Côte d'Ivoire numbers.
const CI_NEW = '+2250700000001', CI_OLD = '+22500000001';

test('former number: used when the current number has no WhatsApp account', async () => {
  const wa = fakeWhatsApp({ [CI_OLD]: 'old' });
  const d = deps([{ resourceName: 'people/c1', numbers: [CI_NEW], photo: none }], wa);
  const { counts } = await runSync(d);
  assert.equal(counts.set, 1);
  assert.equal(counts.viaFormerNumber, 1);
  assert.equal(d.writes[0].sourceNumber, CI_OLD, 'the marker keeps the number that gave the photo');
  assert.ok(d.lines.some((l) => l.includes('former numbers (renumbered countries): 1 of 1')));
  assert.ok(!d.lines.join('\n').includes('+225'), 'no phone number in the log');
});

test('former number: ignored when the current number has an account, even without a photo', async () => {
  const wa = fakeWhatsApp({ [CI_NEW]: null, [CI_OLD]: 'old' });
  const d = deps([{ resourceName: 'people/c1', numbers: [CI_NEW], photo: none }], wa);
  const { counts } = await runSync(d);
  assert.equal(counts.set, 0);
  assert.equal(counts.noPhoto, 1);
  assert.deepEqual(wa.requests, [CI_NEW], 'no photo request for the former number');
});

test('former number: the next run is unchanged, and switches when the account moves to the new number', async () => {
  const contact = { resourceName: 'people/c1', numbers: [CI_NEW], photo: script('old', CI_OLD) };
  let r = await runSync(deps([contact], fakeWhatsApp({ [CI_OLD]: 'old' })));
  assert.equal(r.counts.unchanged, 1);
  const d = deps([contact], fakeWhatsApp({ [CI_NEW]: 'new', [CI_OLD]: 'old' }));
  r = await runSync(d);
  assert.equal(r.counts.updated, 1);
  assert.equal(d.writes[0].sourceNumber, CI_NEW);
});

test('former number: a number without a rule changes nothing (no extra lookup)', async () => {
  const wa = fakeWhatsApp({ [A]: '1' });
  const d = deps([{ resourceName: 'people/c1', numbers: [A, B], photo: none }], wa);
  const { counts } = await runSync(d);
  assert.equal(counts.set, 1);
  assert.equal(counts.viaFormerNumber, 0);
  assert.ok(!d.lines.some((l) => l.includes('former numbers')));
});

// Rule 4, REPLACE_GOOGLE_PROFILE_PHOTOS: the web app sends the setting with the contact list.
const profiled = (photo) => ({ ...photo, profile: true });
const keepProfile = { replaceProfilePhotos: false };

test('decideProfile: only decides when the setting is false and the person has a Google profile photo', () => {
  assert.equal(decideProfile(profiled(none), { replaceProfilePhotos: true }), null);
  assert.equal(decideProfile(profiled(none), {}), null, 'default: WhatsApp photo over the Google one');
  assert.equal(decideProfile(none, keepProfile), null);
  assert.equal(decideProfile(script('7', A), keepProfile), null, 'no profile photo any more: WhatsApp photo kept');
  assert.equal(decideProfile(profiled(none), keepProfile), 'profile');
  assert.equal(decideProfile(profiled(script('7', A)), keepProfile), 'remove');
  assert.equal(decideProfile(profiled(mine), keepProfile), null);
});

test('profile photos replaced (default): a Google profile photo changes nothing', async () => {
  const wa = fakeWhatsApp({ [A]: 'a1' });
  const d = deps({ contacts: [{ resourceName: 'people/c1', numbers: [A], photo: profiled(none) }],
    settings: { replaceProfilePhotos: true } }, wa);
  const { counts } = await runSync(d);
  assert.equal(counts.set, 1);
  assert.equal(counts.profileKept, 0);
});

test('profile photos kept: script photos over them are removed, the others are left, no WhatsApp request', async () => {
  const wa = fakeWhatsApp({ [A]: 'a1', [B]: 'b1', [C]: 'c1' });
  const removed = [];
  const contacts = [
    { resourceName: 'people/c1', numbers: [A], photo: profiled(script('a1', A)) }, // remove
    { resourceName: 'people/c2', numbers: [B], photo: profiled(none) }, // Google photo left as is
    { resourceName: 'people/c3', numbers: [C], photo: script('c0', C) }, // no Google photo: updated as usual
    { resourceName: 'people/c4', numbers: [A], photo: profiled(mine) }, // never touched
  ];
  const d = deps({ contacts, settings: keepProfile }, wa, {
    removePhotos: async (items) => { removed.push(...items); return items.map(() => ({ ok: true })); },
  });
  const { counts } = await runSync(d);
  assert.deepEqual(removed, ['people/c1']);
  assert.deepEqual(d.writes.map((w) => w.resourceName), ['people/c3']);
  assert.deepEqual(wa.requests, [C], 'only the contact without a Google profile photo is looked up');
  assert.equal(counts.removed, 1);
  assert.equal(counts.profileKept, 1);
  assert.equal(counts.updated, 1);
  assert.equal(counts.mine, 1);
  assert.ok(d.lines.some((l) => l.includes('1 to remove and 1 left as is')));

  const dry = await runSync(deps({ contacts, settings: keepProfile }, fakeWhatsApp({ [C]: 'c1' })), { dryRun: true });
  assert.deepEqual(dry.planned, [{ action: 'remove', resourceName: 'people/c1' }, { action: 'update', resourceName: 'people/c3' }]);
});

test('profile photos kept: a failed removal is counted, several in a row stop the run', async () => {
  const contacts = Array.from({ length: MAX_CONSECUTIVE_FAILURES + 2 }, (_, i) =>
    ({ resourceName: `people/c${i}`, numbers: [A], photo: profiled(script('a1', A)) }));
  const refuse = { removePhotos: async (items) => items.map(() => ({ ok: false, error: 'No Google profile photo any more' })) };
  const one = await runSync(deps({ contacts: contacts.slice(0, 1), settings: keepProfile }, fakeWhatsApp({}), refuse));
  assert.equal(one.counts.failed, 1);
  assert.equal(one.counts.removed, 0);
  const offline = { removePhotos: async () => { throw new Error('network down'); } };
  await assert.rejects(runSync(deps({ contacts, settings: keepProfile }, fakeWhatsApp({}), offline)), /failures in a row/);
});
