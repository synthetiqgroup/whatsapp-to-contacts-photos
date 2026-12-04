// Tests locaux de apps-script/Code.gs contre un faux service People.
// Lancer : node --test apps-script/test/
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const code = readFileSync(new URL('../Code.gs', import.meta.url), 'utf8');

let db, ctx, n, logs;
const clone = (o) => JSON.parse(JSON.stringify(o));

function fakePeople() {
  const bump = (rn) => { db[rn].etag = 'e' + (++n); };
  return {
    People: {
      get: (rn) => clone(db[rn]),
      updateContactPhoto: (body, rn) => {
        bump(rn);
        db[rn].photos = [{ url: `https://lh3.googleusercontent.com/contacts/P${n}=s100`, metadata: { source: { type: 'CONTACT' } } }];
        return { person: clone(db[rn]) };
      },
      deleteContactPhoto: (rn) => { bump(rn); db[rn].photos = []; return { person: clone(db[rn]) }; },
      updateContact: (body, rn, opts) => {
        assert.equal(opts.updatePersonFields, 'clientData');
        if (body.etag !== db[rn].etag) throw new Error('etag périmé');
        bump(rn);
        // Comme Google (constaté) : liste vide, champ omis ou entrée à valeur vide → ignorés.
        const kept = (body.clientData || []).filter((d) => d.value !== '');
        if (kept.length) db[rn].clientData = kept;
        return clone(db[rn]);
      },
      Connections: {
        list: (who, opts) => {
          const all = Object.values(db).map(clone);
          const start = opts.pageToken ? Number(opts.pageToken) : 0;
          const size = 2; // petites pages pour tester la pagination
          const next = start + size < all.length ? String(start + size) : undefined;
          return { connections: all.slice(start, start + size), nextPageToken: next };
        },
      },
    },
  };
}

beforeEach(() => {
  db = {}; n = 0; logs = [];
  ctx = vm.createContext({
    People: fakePeople(),
    Utilities: { sleep() {} },
    console: { log: (fmt, ...a) => logs.push(a.reduce((s, x) => s.replace('%s', x), String(fmt))) },
  });
  vm.runInContext(code, ctx);
});

const contact = (id, extra) => {
  db[`people/c${id}`] = { resourceName: `people/c${id}`, etag: 'e0', ...extra };
};
const marked = (url, w = 'w', num = '+33600000001') =>
  [{ key: 'wa-contact-photo', value: JSON.stringify({ u: url, w, n: num }) }];

test('normalisation des numéros', () => {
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

test('numéros : ordre de la fiche, canonicalForm prioritaire, sans doublon', () => {
  contact(1, { phoneNumbers: [
    { value: '07 00 00 00 02' },
    { value: 'n importe quoi', canonicalForm: '+33600000001' },
    { value: '+33 7 00 00 00 02' },
  ] });
  assert.deepEqual([...ctx.phoneNumbers_(db['people/c1'])], ['+33700000002', '+33600000001']);
});

test('état de la photo : aucune, initiale, profil Google, la mienne, celle du script', () => {
  const S = (p) => ctx.photoStatus_(p).state;
  assert.equal(S({}), 'none');
  assert.equal(S({ photos: [{ url: 'x', default: true, metadata: { source: { type: 'CONTACT' } } }] }), 'none');
  assert.equal(S({ photos: [{ url: 'x', metadata: { source: { type: 'PROFILE' } } }] }), 'none');
  assert.equal(S({ photos: [{ url: 'x', metadata: { source: { type: 'CONTACT' } } }] }), 'mine');
  assert.equal(S({ photos: [{ url: 'u=s100', metadata: { source: { type: 'CONTACT' } } }], clientData: marked('u=s100') }), 'script');
  // Taille différente dans l'URL : même photo.
  assert.equal(S({ photos: [{ url: 'u=s1600', metadata: { source: { type: 'CONTACT' } } }], clientData: marked('u=s100') }), 'script');
  // Marqueur périmé (photo remplacée par moi) : la mienne.
  assert.equal(S({ photos: [{ url: 'autre=s100', metadata: { source: { type: 'CONTACT' } } }], clientData: marked('u=s100') }), 'mine');
  // Marqueur illisible : ignoré.
  assert.equal(S({ photos: [{ url: 'u', metadata: { source: { type: 'CONTACT' } } }], clientData: [{ key: 'wa-contact-photo', value: '{' }] }), 'mine');
  assert.equal(S({ photos: [{ url: 'u', metadata: { source: { type: 'CONTACT' } } }], clientData: [{ key: 'wa-contact-photo', value: '{}' }] }), 'mine');
  assert.equal(S({ photos: [{ url: 'u', metadata: { source: { type: 'CONTACT' } } }], clientData: [{ key: 'wa-contact-photo', value: 'aucun' }] }), 'mine');
});

test('liste : contacts avec numéro seulement, pagination, aucun nom renvoyé', () => {
  contact(1, { names: [{ givenName: 'Secret' }], phoneNumbers: [{ value: '0600000001' }] });
  contact(2, { phoneNumbers: [] });
  contact(3, { phoneNumbers: [{ value: '0600000003' }] });
  contact(4, { phoneNumbers: [{ value: '0600000004' }] });
  const list = ctx.listContacts_();
  assert.deepEqual(clone(list.map((c) => c.resourceName)), ['people/c1', 'people/c3', 'people/c4']);
  assert.ok(!JSON.stringify(list).includes('Secret'));
});

test('setPhoto : pose la photo et le marqueur, garde le clientData des autres applis', () => {
  contact(1, { photos: [{ url: 'g', metadata: { source: { type: 'PROFILE' } } }], clientData: [{ key: 'autre', value: 'garde' }] });
  const url = ctx.setPhoto_('people/c1', 'AAA', 'w1', '+33600000001');
  const p = db['people/c1'];
  assert.equal(ctx.photoStatus_(p).state, 'script');
  assert.equal(ctx.photoStatus_(p).waPhotoId, 'w1');
  assert.equal(JSON.parse(p.clientData.find((d) => d.key === 'wa-contact-photo').value).u, url);
  assert.ok(p.clientData.some((d) => d.key === 'autre' && d.value === 'garde'));
});

test('setPhoto : met à jour une photo du script, remet une photo supprimée', () => {
  contact(1, {});
  ctx.setPhoto_('people/c1', 'AAA', 'w1', '+33600000001');
  ctx.setPhoto_('people/c1', 'AAA', 'w2', '+33600000002');
  assert.equal(ctx.photoStatus_(db['people/c1']).waPhotoId, 'w2');
  assert.equal(db['people/c1'].clientData.filter((d) => d.key === 'wa-contact-photo').length, 1);
  db['people/c1'].photos = []; // supprimée par moi dans Contacts
  assert.equal(ctx.photoStatus_(db['people/c1']).state, 'none');
  ctx.setPhoto_('people/c1', 'AAA', 'w2', '+33600000002');
  assert.equal(ctx.photoStatus_(db['people/c1']).state, 'script');
});

test('setPhoto : refuse une photo assignée par moi et les paramètres invalides', () => {
  contact(1, { photos: [{ url: 'm', metadata: { source: { type: 'CONTACT' } } }] });
  assert.throws(() => ctx.setPhoto_('people/c1', 'AAA', 'w1', ''), /assignée par moi/);
  assert.equal(db['people/c1'].photos[0].url, 'm');
  assert.throws(() => ctx.setPhoto_('people/../c1', 'AAA', 'w1', ''), /resourceName invalide/);
  assert.throws(() => ctx.setPhoto_('people/c1', '', 'w1', ''), /Image manquante/);
  assert.throws(() => ctx.setPhoto_('people/c1', 'AAA', '', ''), /Identifiant/);
});

test('setPhoto : si le marqueur échoue, la photo est retirée', () => {
  contact(1, {});
  ctx.People.People.updateContact = () => { throw new Error('refusé'); };
  assert.throws(() => ctx.setPhoto_('people/c1', 'AAA', 'w1', ''), /refusé/);
  assert.equal(ctx.photoStatus_(db['people/c1']).state, 'none');
});

test('retour arrière : seulement les photos du script, tous les marqueurs effacés', () => {
  contact(1, {});
  contact(2, { photos: [{ url: 'mienne', metadata: { source: { type: 'CONTACT' } } }] });
  contact(3, { photos: [{ url: 'mienne3', metadata: { source: { type: 'CONTACT' } } }], clientData: [...marked('ancienne'), { key: 'autre', value: 'garde' }] });
  ctx.setPhoto_('people/c1', 'AAA', 'w1', '');
  ctx.removeScriptPhotos();
  assert.equal(ctx.photoStatus_(db['people/c1']).state, 'none');
  assert.deepEqual(clone(db['people/c1'].clientData), [{ key: 'wa-contact-photo', value: 'aucun' }]);
  assert.equal(ctx.readMarker_(db['people/c1']), null);
  assert.equal(db['people/c2'].photos[0].url, 'mienne');
  assert.equal(db['people/c3'].photos[0].url, 'mienne3');
  assert.deepEqual(clone(db['people/c3'].clientData), [{ key: 'autre', value: 'garde' }, { key: 'wa-contact-photo', value: 'aucun' }]);
  assert.match(logs.at(-1), /supprimées : 1 · marqueurs effacés : 2 · restant : 0/);
  ctx.removeScriptPhotos(); // relance : plus rien à faire
  assert.match(logs.at(-1), /supprimées : 0 · marqueurs effacés : 0 · restant : 0/);
});

test('withRetry_ : réessaie sur quota, abandonne sur autre erreur', () => {
  let calls = 0;
  assert.equal(ctx.withRetry_(() => { if (++calls < 3) throw new Error('429 RESOURCE_EXHAUSTED'); return 'ok'; }), 'ok');
  assert.equal(calls, 3);
  calls = 0;
  assert.throws(() => ctx.withRetry_(() => { calls++; throw new Error('Not found'); }), /Not found/);
  assert.equal(calls, 1);
});
