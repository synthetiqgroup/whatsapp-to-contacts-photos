/**
 * Fonctions de validation, à lancer à la main depuis l'éditeur (Exécuter), dans cet ordre.
 * Elles servent à cocher les « Points à valider » de docs/DESIGN.md.
 *
 *   1. diagnostic()          lecture seule : sources de photo et numéros de tout le carnet
 *   2. testCreerContact()    crée un contact de test « ZZ test whatsapp-to-contacts-photos »
 *   3. testPoserPhoto()      pose une image de test + marqueur, relit le résultat
 *   →  ouvrir le contact de test dans l'appli Contacts : le marqueur ne doit être visible nulle part
 *   4. testRelire()          quelques minutes plus tard : l'URL est-elle stable ? l'état vaut-il « script » ?
 *   5. testRetourArriere()   lance removeScriptPhotos() (seul le contact de test a un marqueur à ce stade)
 *   6. testSupprimerContact() supprime le contact de test
 *
 * Bonus : remplacer à la main la photo du contact de test dans Contacts, puis testRelire() → état « mine ».
 */

const TEST_PROPERTY = 'TEST_CONTACT';
const TEST_NAME = 'ZZ test whatsapp-to-contacts-photos';

function diagnostic() {
  const stats = {
    contacts: 0, avecNumero: 0, numerosIgnores: 0,
    aucunePhoto: 0, initialeSeule: 0, profilGoogleSeul: 0, photoAssignee: 0,
    etatScript: 0, avecMarqueur: 0,
  };
  const formes = {};
  const ignores = [];

  forEachConnection_(function (person) {
    stats.contacts++;
    const numbers = phoneNumbers_(person);
    if (numbers.length) stats.avecNumero++;
    (person.phoneNumbers || []).forEach(function (p) {
      if (!normalizeNumber_(p.canonicalForm || p.value)) {
        stats.numerosIgnores++;
        if (ignores.length < 10) ignores.push(p.value);
      }
    });

    const photos = person.photos || [];
    if (photos.length === 0) stats.aucunePhoto++;
    else if (contactPhoto_(person)) stats.photoAssignee++;
    else if (photos.some(function (p) { return p.metadata && p.metadata.source && p.metadata.source.type === 'PROFILE' && !p.default; })) stats.profilGoogleSeul++;
    else stats.initialeSeule++;

    if (photoStatus_(person).state === 'script') stats.etatScript++;
    if (readMarker_(person)) stats.avecMarqueur++;

    // Formes rencontrées : combinaisons source/default, pour vérifier qu'on ne rate aucun cas.
    const forme = photos.map(function (p) {
      return ((p.metadata && p.metadata.source && p.metadata.source.type) || '?') + (p.default ? ':default' : '');
    }).join(' + ') || '(aucune)';
    formes[forme] = (formes[forme] || 0) + 1;
  });

  console.log('Statistiques : %s', JSON.stringify(stats, null, 2));
  console.log('Formes de photos rencontrées : %s', JSON.stringify(formes, null, 2));
  if (ignores.length) console.log('Exemples de numéros ignorés (non normalisables) : %s', ignores.join(' | '));
}

function testCreerContact() {
  const person = People.People.createContact({
    names: [{ givenName: TEST_NAME }],
    phoneNumbers: [{ value: '+33600000000', type: 'mobile' }],
  }, { personFields: PERSON_FIELDS });
  PropertiesService.getScriptProperties().setProperty(TEST_PROPERTY, person.resourceName);
  console.log('Contact de test créé : %s', person.resourceName);
  console.log('État initial : %s', JSON.stringify(photoStatus_(person)));
}

function testPoserPhoto() {
  const rn = testResourceName_();
  const url = setPhoto_(rn, TEST_JPEG_BASE64, 'test-photo-id-1', '+33600000000');
  console.log('Photo posée, URL renvoyée : %s', url);
  PropertiesService.getScriptProperties().setProperty(TEST_PROPERTY + '_URL', url);

  const person = People.People.get(rn, { personFields: PERSON_FIELDS });
  console.log('Relecture immédiate — état : %s', JSON.stringify(photoStatus_(person)));
  console.log('Relecture immédiate — URL identique : %s', samePhotoUrl_(url, (contactPhoto_(person) || {}).url));
  console.log('clientData : %s', JSON.stringify(person.clientData || []));
  console.log('→ Ouvre « %s » dans l\'appli Contacts et vérifie que le marqueur n\'apparaît nulle part.', TEST_NAME);
}

function testRelire() {
  const rn = testResourceName_();
  const first = PropertiesService.getScriptProperties().getProperty(TEST_PROPERTY + '_URL');
  const person = People.People.get(rn, { personFields: PERSON_FIELDS });
  const photo = contactPhoto_(person);
  console.log('URL actuelle : %s', photo ? photo.url : '(aucune photo assignée)');
  console.log('URL posée    : %s', first);
  console.log('URL stable : %s', samePhotoUrl_(first, photo && photo.url));
  console.log('État : %s', JSON.stringify(photoStatus_(person)));
  console.log('Photos brutes : %s', JSON.stringify(person.photos || []));
}

function testRetourArriere() {
  removeScriptPhotos();
  const person = People.People.get(testResourceName_(), { personFields: PERSON_FIELDS });
  console.log('Après retour arrière — état : %s, clientData : %s',
    JSON.stringify(photoStatus_(person)), JSON.stringify(person.clientData || []));
}

function testSupprimerContact() {
  const rn = testResourceName_();
  People.People.deleteContact(rn);
  PropertiesService.getScriptProperties().deleteProperty(TEST_PROPERTY);
  PropertiesService.getScriptProperties().deleteProperty(TEST_PROPERTY + '_URL');
  console.log('Contact de test supprimé : %s', rn);
}

function testResourceName_() {
  const rn = PropertiesService.getScriptProperties().getProperty(TEST_PROPERTY);
  if (!rn) throw new Error('Pas de contact de test : lancer testCreerContact() d\'abord.');
  return rn;
}

/** Image de test 200×200 (fond vert, carré blanc), JPEG en base64. */
const TEST_JPEG_BASE64 = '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';
