// Local tests of apps-script/Code.gs against a fake People service.
// Run: node --test 'apps-script/test/*.test.mjs'
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const code = readFileSync(new URL('../Code.gs', import.meta.url), 'utf8');

const JPEG = '/9j/4AAQ';
const NUM = '+33600000001';

let lockBusy = false;
let db, ctx, n, logs, errors, props;
const clone = (o) => JSON.parse(JSON.stringify(o));

/** Fake People API, mimicking the behaviour observed on a real account (2026-12-04). */
function fakePeople() {
  const bump = (rn) => { db[rn].etag = 'e' + (++n); };
  // The contact's own photo changes; the person's Google profile photo (PROFILE) stays listed after it.
  const profile = (rn) => (db[rn].photos || []).filter((p) => p.metadata?.source?.type === 'PROFILE');
  const people = {
    get: (rn) => clone(db[rn]),
    updateContactPhoto: (body, rn) => {
      bump(rn);
      db[rn].photos = [{ url: `https://lh3.googleusercontent.com/contacts/P${n}=s100`, metadata: { source: { type: 'CONTACT' } } }, ...profile(rn)];
      return { person: clone(db[rn]) };
    },
    deleteContactPhoto: (rn) => { bump(rn); db[rn].photos = profile(rn); return { person: clone(db[rn]) }; },
    updateContact: (body, rn, opts) => {
      assert.equal(opts.updatePersonFields, 'clientData');
      if (body.etag !== db[rn].etag) throw new Error('Request person.etag is different than the current person.etag');
      bump(rn);
      // Observed: an empty list, an omitted field or an empty value deletes nothing.
      const kept = (body.clientData || []).filter((d) => d.value !== '');
      if (kept.length) db[rn].clientData = kept;
      return clone(db[rn]);
    },
    Connections: {
      list: (who, opts) => {
        const all = Object.values(db).map(clone);
        const start = opts.pageToken ? Number(opts.pageToken) : 0;
        const size = 2; // small pages to exercise pagination
        const next = start + size < all.length ? String(start + size) : undefined;
        return { connections: all.slice(start, start + size), nextPageToken: next };
      },
    },
  };
  return { People: people };
}

beforeEach(() => {
  db = {}; n = 0; logs = []; errors = []; lockBusy = false; props = {};
  const fmt = (f, a) => a.reduce((s, x) => s.replace('%s', x), String(f));
  ctx = vm.createContext({
    People: fakePeople(),
    Utilities: { sleep() {} },
    LockService: { getScriptLock: () => ({ tryLock: () => !lockBusy, releaseLock() {} }) },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => props[k] ?? null,
        getProperties: () => ({ ...props }),
        setProperty: (k, v) => { props[k] = String(v); },
        deleteProperty: (k) => { delete props[k]; },
      }),
    },
    console: {
      log: (f, ...a) => logs.push(fmt(f, a)),
      warn: (f, ...a) => logs.push(fmt(f, a)),
      error: (f, ...a) => errors.push(fmt(f, a)),
    },
  });
  vm.runInContext(code, ctx);
});

const contact = (id, extra) => {
  db[`people/c${id}`] = { resourceName: `people/c${id}`, etag: 'e0', ...extra };
};
const marked = (url, w = 'w', num = NUM) =>
  [{ key: 'wa-contact-photo', value: JSON.stringify({ u: url, w, n: num }) }];
const assigned = (url) => [{ url, metadata: { source: { type: 'CONTACT' } } }];
const googleProfile = (url = 'g') => ({ url, metadata: { source: { type: 'PROFILE' } } });

test('phone number normalization', () => {
  const N = ctx.normalizeNumber_;
  assert.equal(N('06 12 34 56 78'), '+33612345678');
  assert.equal(N('06.12.34.56.78'), '+33612345678');
  assert.equal(N('0033 6 12 34 56 78'), '+33612345678');
  assert.equal(N('+44 7700 900123'), '+447700900123');
  assert.equal(N('612345678'), '+33612345678');
  assert.equal(N('12'), null);
  assert.equal(N('3615'), null);
  assert.equal(N(''), null);
});

test('phone number normalization: country set by the DEFAULT_COUNTRY_CODE property', () => {
  props.DEFAULT_COUNTRY_CODE = '44';
  const N = ctx.normalizeNumber_;
  assert.equal(N('07700 900123'), '+447700900123');
  assert.equal(N('+33 6 12 34 56 78'), '+33612345678', 'international numbers unchanged');
  assert.equal(N('612345678'), null, 'the 9 bare digits rule is French only');
});

test('phone number normalization: an invalid DEFAULT_COUNTRY_CODE falls back to France', () => {
  props.DEFAULT_COUNTRY_CODE = '+44';
  assert.equal(ctx.normalizeNumber_('06 12 34 56 78'), '+33612345678');
});

test('numbers: contact order, canonicalForm first, no duplicates', () => {
  contact(1, { phoneNumbers: [
    { value: '07 00 00 00 02' },
    { value: 'garbage', canonicalForm: NUM },
    { value: '+33 7 00 00 00 02' },
  ] });
  assert.deepEqual([...ctx.phoneNumbers_(db['people/c1'])], ['+33700000002', NUM]);
});

test('photo state: none, initial, Google profile, mine, script', () => {
  const S = (p) => ctx.photoStatus_(p).state;
  assert.equal(S({}), 'none');
  assert.equal(S({ photos: [{ url: 'x', default: true, metadata: { source: { type: 'CONTACT' } } }] }), 'none');
  assert.equal(S({ photos: [{ url: 'x', metadata: { source: { type: 'PROFILE' } } }] }), 'none');
  assert.equal(S({ photos: assigned('x') }), 'mine');
  assert.equal(S({ photos: assigned('u=s100'), clientData: marked('u=s100') }), 'script');
  // Different size suffix: same photo.
  assert.equal(S({ photos: assigned('u=s1600'), clientData: marked('u=s100') }), 'script');
  // Stale marker (photo replaced by me): mine.
  assert.equal(S({ photos: assigned('other=s100'), clientData: marked('u=s100') }), 'mine');
  // Unreadable or cleared markers are ignored.
  for (const value of ['{', '{}', 'none', 'aucun', '']) {
    assert.equal(S({ photos: assigned('u'), clientData: [{ key: 'wa-contact-photo', value }] }), 'mine', value);
  }
});

test('list: contacts with a number only, pagination, no name returned', () => {
  contact(1, { names: [{ givenName: 'Secret' }], phoneNumbers: [{ value: '0600000001' }] });
  contact(2, { phoneNumbers: [] });
  contact(3, { phoneNumbers: [{ value: '0600000003' }] });
  contact(4, { phoneNumbers: [{ value: '0600000004' }] });
  const list = ctx.listContacts_();
  assert.deepEqual(clone(list.map((c) => c.resourceName)), ['people/c1', 'people/c3', 'people/c4']);
  assert.ok(!JSON.stringify(list).includes('Secret'));
});

test('setPhoto: sets photo and marker, keeps other apps\' clientData', () => {
  contact(1, { photos: [{ url: 'g', metadata: { source: { type: 'PROFILE' } } }], clientData: [{ key: 'other', value: 'keep' }] });
  const url = ctx.setPhoto_('people/c1', JPEG, 'w1', NUM);
  const p = db['people/c1'];
  assert.equal(ctx.photoStatus_(p).state, 'script');
  assert.equal(ctx.photoStatus_(p).waPhotoId, 'w1');
  assert.equal(ctx.photoStatus_(p).sourceNumber, NUM);
  assert.equal(ctx.readMarker_(p).u, url);
  assert.ok(p.clientData.some((d) => d.key === 'other' && d.value === 'keep'));
});

test('setPhoto: updates a script photo, sets back a photo I deleted', () => {
  contact(1, {});
  ctx.setPhoto_('people/c1', JPEG, 'w1', NUM);
  ctx.setPhoto_('people/c1', JPEG, 'w2', '+33600000002');
  assert.equal(ctx.photoStatus_(db['people/c1']).waPhotoId, 'w2');
  assert.equal(db['people/c1'].clientData.filter((d) => d.key === 'wa-contact-photo').length, 1);
  db['people/c1'].photos = []; // deleted by me in Contacts
  assert.equal(ctx.photoStatus_(db['people/c1']).state, 'none');
  ctx.setPhoto_('people/c1', JPEG, 'w2', '+33600000002');
  assert.equal(ctx.photoStatus_(db['people/c1']).state, 'script');
});

test('setPhotos: one request, one result per contact, a failure does not stop the others', () => {
  contact(1, {});
  contact(2, { photos: assigned('mine') });
  contact(3, {});
  const { results } = ctx.handle_('setPhotos', { items: [
    { resourceName: 'people/c1', jpegBase64: JPEG, waPhotoId: 'w1', sourceNumber: NUM },
    { resourceName: 'people/c2', jpegBase64: JPEG, waPhotoId: 'w2', sourceNumber: NUM },
    { resourceName: 'people/c3', jpegBase64: JPEG, waPhotoId: 'w3', sourceNumber: NUM },
  ] });
  assert.deepEqual(clone(results).map((r) => [r.resourceName, r.ok]), [['people/c1', true], ['people/c2', false], ['people/c3', true]]);
  assert.match(results[1].error, /assigned by me/);
  assert.equal(ctx.photoStatus_(db['people/c3']).state, 'script');
  assert.equal(db['people/c2'].photos[0].url, 'mine');
  for (const items of [undefined, [], Array(11).fill({})]) {
    assert.throws(() => ctx.handle_('setPhotos', { items }), /1 to 10 photos/);
  }
});

test('setPhoto: refuses a photo assigned by me and invalid parameters', () => {
  contact(1, { photos: assigned('m') });
  assert.throws(() => ctx.setPhoto_('people/c1', JPEG, 'w1', NUM), /assigned by me/);
  assert.equal(db['people/c1'].photos[0].url, 'm');
  contact(2, {});
  assert.throws(() => ctx.setPhoto_('people/../c2', JPEG, 'w1', NUM), /Invalid resourceName/);
  assert.throws(() => ctx.setPhoto_('people/c2', '', 'w1', NUM), /base64-encoded JPEG/);
  assert.throws(() => ctx.setPhoto_('people/c2', 'iVBORw0KGgo', 'w1', NUM), /base64-encoded JPEG/);
  assert.throws(() => ctx.setPhoto_('people/c2', JPEG + 'A'.repeat(6 * 1024 * 1024), 'w1', NUM), /too large/);
  assert.throws(() => ctx.setPhoto_('people/c2', JPEG, '', NUM), /photo id/);
  assert.throws(() => ctx.setPhoto_('people/c2', JPEG, 'a b', NUM), /photo id/);
  assert.throws(() => ctx.setPhoto_('people/c2', JPEG, 'w1', '0600000001'), /source number/);
  assert.equal(n, 0, 'no write on invalid input');
});

test('setPhoto: if the marker cannot be written, the photo is removed', () => {
  contact(1, {});
  ctx.People.People.updateContact = () => { throw new Error('denied'); };
  assert.throws(() => ctx.setPhoto_('people/c1', JPEG, 'w1', NUM), /denied/);
  assert.equal(ctx.photoStatus_(db['people/c1']).state, 'none');
});

test('setPhoto: original error kept even if the cleanup fails too', () => {
  contact(1, {});
  ctx.People.People.updateContact = () => { throw new Error('denied'); };
  ctx.People.People.deleteContactPhoto = () => { throw new Error('cleanup failed'); };
  assert.throws(() => ctx.setPhoto_('people/c1', JPEG, 'w1', NUM), /denied/);
  assert.match(errors[0], /Could not remove the unmarked photo of people\/c1: cleanup failed/);
});

const pendingKeys = () => Object.keys(props).filter((k) => k.startsWith('PENDING_PHOTO_'));

test('journal: a successful or cleaned-up write leaves no note', () => {
  contact(1, {});
  contact(2, {});
  ctx.setPhoto_('people/c1', JPEG, 'w1', NUM);
  ctx.People.People.updateContact = () => { throw new Error('denied'); };
  assert.throws(() => ctx.setPhoto_('people/c2', JPEG, 'w2', NUM), /denied/);
  assert.deepEqual(pendingKeys(), []);
});

/** Simulates an execution killed between the photo and the marker: no catch block runs. */
function killedAfterPhoto(rn, waPhotoId) {
  const kill = new Error('execution killed');
  ctx.People.People.updateContact = () => { throw kill; };
  ctx.People.People.deleteContactPhoto = () => { throw kill; };
  assert.throws(() => ctx.setPhoto_(rn, JPEG, waPhotoId, NUM));
  ctx.People = fakePeople(); // the next execution
}

test('journal: a write cut short between photo and marker is completed at the next call', () => {
  contact(1, { phoneNumbers: [{ value: NUM }] });
  killedAfterPhoto('people/c1', 'w1');
  assert.equal(ctx.photoStatus_(db['people/c1']).state, 'mine', 'without the journal it would look like mine');
  assert.deepEqual(pendingKeys(), ['PENDING_PHOTO_people/c1']);

  const { contacts } = ctx.handle_('list', {});
  const c1 = contacts.find((c) => c.resourceName === 'people/c1');
  assert.deepEqual(clone(c1.photo), { state: 'script', waPhotoId: 'w1', sourceNumber: NUM });
  assert.deepEqual(pendingKeys(), []);
  assert.ok(logs.some((l) => /people\/c1 completed: marker written/.test(l)));
});

test('journal: an update cut short (old script photo replaced, marker still old) is completed too', () => {
  contact(1, {});
  ctx.setPhoto_('people/c1', JPEG, 'w1', NUM);
  killedAfterPhoto('people/c1', 'w2');
  ctx.recoverPendingPhotos_();
  assert.equal(ctx.photoStatus_(db['people/c1']).waPhotoId, 'w2');
});

test('journal: nothing half done → note dropped, contact untouched', () => {
  contact(1, {}); // the photo upload itself never happened
  props['PENDING_PHOTO_people/c1'] = JSON.stringify({ w: 'w1', n: NUM, t: new Date().toISOString() });
  const etag = db['people/c1'].etag;
  assert.deepEqual(clone(ctx.recoverPendingPhotos_()), { completed: 0, dropped: 1, failed: 0 });
  assert.equal(db['people/c1'].etag, etag);
  assert.deepEqual(pendingKeys(), []);
});

test('journal: a note older than 24 h is dropped and the photo left as the owner\'s', () => {
  contact(1, { photos: assigned('x') });
  props['PENDING_PHOTO_people/c1'] = JSON.stringify({ w: 'w1', n: NUM, t: new Date(Date.now() - 25 * 3600e3).toISOString() });
  ctx.recoverPendingPhotos_();
  assert.equal(ctx.photoStatus_(db['people/c1']).state, 'mine');
  assert.deepEqual(pendingKeys(), []);
});

test('journal: an unreadable contact keeps its note for the next call', () => {
  props['PENDING_PHOTO_people/c9'] = JSON.stringify({ w: 'w1', n: NUM, t: new Date().toISOString() });
  ctx.People.People.get = () => { throw new Error('Requested entity was not found'); };
  assert.equal(ctx.recoverPendingPhotos_().failed, 1);
  assert.deepEqual(pendingKeys(), ['PENDING_PHOTO_people/c9']);
});

test('journal: the rollback completes a write cut short, then removes the photo', () => {
  contact(1, {});
  killedAfterPhoto('people/c1', 'w1');
  const counts = ctx.removeScriptPhotos();
  assert.equal(counts.removed, 1);
  assert.equal(ctx.photoStatus_(db['people/c1']).state, 'none');
});

test('marker: retries once with a fresh contact on an etag conflict', () => {
  contact(1, { clientData: marked('old') });
  const stale = clone(db['people/c1']);
  db['people/c1'].etag = 'changed-elsewhere';
  ctx.writeMarker_(stale, null);
  assert.equal(ctx.readMarker_(db['people/c1']), null);
});

test('rollback: only script photos, every marker cleared, safe to run again', () => {
  contact(1, {});
  contact(2, { photos: assigned('mine') });
  contact(3, { photos: assigned('mine3'), clientData: [...marked('old'), { key: 'other', value: 'keep' }] });
  ctx.setPhoto_('people/c1', JPEG, 'w1', NUM);
  ctx.removeScriptPhotos();
  assert.equal(ctx.photoStatus_(db['people/c1']).state, 'none');
  assert.deepEqual(clone(db['people/c1'].clientData), [{ key: 'wa-contact-photo', value: 'none' }]);
  assert.equal(db['people/c2'].photos[0].url, 'mine');
  assert.equal(db['people/c3'].photos[0].url, 'mine3');
  assert.deepEqual(clone(db['people/c3'].clientData), [{ key: 'other', value: 'keep' }, { key: 'wa-contact-photo', value: 'none' }]);
  assert.match(logs.at(-1), /removed: 1 · markers cleared: 2 · failed: 0 · remaining: 0/);
  ctx.removeScriptPhotos();
  assert.match(logs.at(-1), /removed: 0 · markers cleared: 0 · failed: 0 · remaining: 0/);
});

test('rollback: waits for the web app lock and changes nothing when busy', () => {
  contact(1, {});
  ctx.setPhoto_('people/c1', JPEG, 'w1', NUM);
  lockBusy = true;
  assert.equal(ctx.removeScriptPhotos(), null);
  assert.match(logs.at(-1), /phone run is using the web app/);
  assert.equal(ctx.photoStatus_(db['people/c1']).state, 'script');
});

test('rollback: one failing contact does not stop the others', () => {
  contact(1, {});
  contact(2, {});
  ctx.setPhoto_('people/c1', JPEG, 'w1', NUM);
  ctx.setPhoto_('people/c2', JPEG, 'w2', NUM);
  const realDelete = ctx.People.People.deleteContactPhoto;
  ctx.People.People.deleteContactPhoto = (rn, o) => {
    if (rn === 'people/c1') throw new Error('boom');
    return realDelete(rn, o);
  };
  ctx.removeScriptPhotos();
  assert.equal(ctx.photoStatus_(db['people/c1']).state, 'script');
  assert.equal(ctx.photoStatus_(db['people/c2']).state, 'none');
  assert.match(errors[0], /Rollback failed for people\/c1: boom/);
  assert.match(logs.at(-2), /failed: 1/);
  assert.match(logs.at(-1), /run removeScriptPhotos again/);
});

test('withRetry_: retries quota and server errors, gives up on others', () => {
  for (const msg of ['429 RESOURCE_EXHAUSTED', 'Quota exceeded for quota metric', 'Internal error encountered.', 'HTTP 503']) {
    let calls = 0;
    assert.equal(ctx.withRetry_(() => { if (++calls < 3) throw new Error(msg); return 'ok'; }), 'ok', msg);
    assert.equal(calls, 3);
  }
  let calls = 0;
  assert.throws(() => ctx.withRetry_(() => { calls++; throw new Error('Requested entity was not found.'); }), /not found/);
  assert.equal(calls, 1);
  calls = 0;
  assert.throws(() => ctx.withRetry_(() => { calls++; throw new Error('HTTP 503'); }), /503/);
  assert.equal(calls, 5);
});

test('list: flags a Google profile photo and gives the REPLACE_GOOGLE_PROFILE_PHOTOS setting', () => {
  contact(1, { phoneNumbers: [{ value: NUM }], photos: [googleProfile()] });
  contact(2, { phoneNumbers: [{ value: NUM }], photos: [{ url: 'i', default: true, metadata: { source: { type: 'PROFILE' } } }] });
  const out = clone(ctx.handle_('list', {}));
  assert.deepEqual(out.settings, { replaceProfilePhotos: true });
  assert.deepEqual(out.contacts.map((c) => c.photo), [{ state: 'none', profile: true }, { state: 'none' }]);
});

test('REPLACE_GOOGLE_PROFILE_PHOTOS: only "false" (any case, spaces) turns it off', () => {
  for (const [value, expected] of [[undefined, true], ['true', true], ['no', true], [' False ', false], ['false', false]]) {
    vm.runInContext('replaceProfilePhotos_cache_ = null', ctx);
    if (value === undefined) delete props.REPLACE_GOOGLE_PROFILE_PHOTOS; else props.REPLACE_GOOGLE_PROFILE_PHOTOS = value;
    assert.equal(ctx.replaceProfilePhotos_(), expected, String(value));
  }
});

test('setPhoto with REPLACE_GOOGLE_PROFILE_PHOTOS=false: refuses a contact with a Google profile photo', () => {
  props.REPLACE_GOOGLE_PROFILE_PHOTOS = 'false';
  contact(1, { photos: [googleProfile()] });
  contact(2, {});
  assert.throws(() => ctx.setPhoto_('people/c1', JPEG, 'w1', NUM), /Google profile photo kept/);
  assert.equal(n, 0);
  ctx.setPhoto_('people/c2', JPEG, 'w2', NUM);
  assert.equal(ctx.photoStatus_(db['people/c2']).state, 'script');
});

test('removePhotos: removes a script photo covering a Google profile photo, and only that', () => {
  contact(1, { photos: [googleProfile()] }); // script photo over a profile photo
  contact(2, {}); // script photo, no profile photo (deleted by the person in between)
  contact(3, { photos: [...assigned('mine'), googleProfile()] }); // photo assigned by me
  ctx.setPhoto_('people/c1', JPEG, 'w1', NUM);
  ctx.setPhoto_('people/c2', JPEG, 'w2', NUM);
  const before = n;
  const refused = clone(ctx.handle_('removePhotos', { items: ['people/c1'] }).results);
  assert.match(refused[0].error, /is not false/, 'refused while the setting is true');
  assert.equal(n, before);

  vm.runInContext('replaceProfilePhotos_cache_ = null', ctx);
  props.REPLACE_GOOGLE_PROFILE_PHOTOS = 'false';
  const { results } = ctx.handle_('removePhotos', { items: ['people/c1', 'people/c2', 'people/c3', 'people/c4', 'bad'] });
  assert.deepEqual(clone(results).map((r) => [r.resourceName, r.ok]),
    [['people/c1', true], ['people/c2', false], ['people/c3', false], ['people/c4', false], ['bad', false]]);
  assert.match(results[1].error, /No Google profile photo any more/);
  assert.match(results[2].error, /Not a photo set by the script/);
  assert.match(results[4].error, /Invalid resourceName/);
  assert.deepEqual(clone(db['people/c1'].photos), [googleProfile()], 'the Google profile photo shows again');
  assert.equal(ctx.readMarker_(db['people/c1']), null);
  assert.equal(ctx.photoStatus_(db['people/c2']).state, 'script', 'WhatsApp photo kept');
  assert.equal(db['people/c3'].photos[0].url, 'mine');
  for (const items of [undefined, [], Array(11).fill('people/c1')]) {
    assert.throws(() => ctx.handle_('removePhotos', { items }), /1 to 10 contacts/);
  }
});
