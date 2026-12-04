/**
 * Validation functions, run by hand from the editor (Run button), in this order.
 * They tick off the "Points to validate" of docs/DESIGN.md.
 *
 *   1. diagnose()            read-only: photo sources and phone numbers of the whole address book
 *   2. testCreateContact()   creates a test contact "ZZ test whatsapp-to-contacts-photos"
 *   3. testSetPhoto()        sets a test image + marker, then reads the result back
 *   →  open the test contact in the Contacts app: the marker must not be visible anywhere
 *   4. testReread()          a few minutes (or days) later: is the URL stable? is the state still "script"?
 *   5. testRollback()        runs removeScriptPhotos() (only the test contact has a marker at this stage)
 *   6. testDeleteContact()   deletes the test contact
 *
 * Bonus: replace the test contact's photo by hand in Contacts, then testReread() → state "mine".
 *
 * photoOrigins()  read-only: every contact whose Google data holds a real (non-generated) photo, with the
 *                 photo's source (CONTACT = assigned to the contact, PROFILE = the person's own Google profile)
 *                 and the script's view of it. Names are printed to the execution log only.
 */

const TEST_PROPERTY = 'TEST_CONTACT';
const TEST_URL_PROPERTY = 'TEST_CONTACT_URL';
const TEST_NAME = 'ZZ test whatsapp-to-contacts-photos';
const TEST_NUMBER = '+33600000000';

function photoOrigins() {
  let pageToken;
  let count = 0;
  do {
    const res = People.People.Connections.list('people/me', {
      personFields: 'names,photos,clientData', pageSize: 1000, pageToken: pageToken,
    });
    (res.connections || []).forEach(function (person) {
      const real = (person.photos || []).filter(function (p) { return !p.default; });
      if (real.length === 0) return;
      count++;
      const name = (person.names && person.names[0] && person.names[0].displayName) || person.resourceName;
      const sources = real.map(function (p) {
        const src = (p.metadata && p.metadata.source) || {};
        return (src.type || '?') + (src.type === 'PROFILE' ? ' (Google profile of the person)' : '') +
          (p.metadata && p.metadata.primary ? ', primary' : '');
      });
      console.log('%s: %s → script sees: %s', name, sources.join(' | '), photoStatus_(person).state);
    });
    pageToken = res.nextPageToken;
  } while (pageToken);
  console.log('%s contacts with a real photo in Google data', count);
}

function diagnose() {
  const stats = {
    contacts: 0, withNumber: 0, ignoredNumbers: 0,
    noPhoto: 0, initialOnly: 0, googleProfileOnly: 0, assignedPhoto: 0,
    scriptState: 0, withMarker: 0,
  };
  const shapes = {};
  const ignored = [];

  forEachConnection_(function (person) {
    stats.contacts++;
    if (phoneNumbers_(person).length) stats.withNumber++;
    (person.phoneNumbers || []).forEach(function (p) {
      if (!normalizeNumber_(p.canonicalForm || p.value)) {
        stats.ignoredNumbers++;
        if (ignored.length < 10) ignored.push(p.value);
      }
    });

    const photos = person.photos || [];
    const isProfile = function (p) { return p.metadata && p.metadata.source && p.metadata.source.type === 'PROFILE'; };
    if (photos.length === 0) stats.noPhoto++;
    else if (contactPhoto_(person)) stats.assignedPhoto++;
    else if (photos.some(function (p) { return isProfile(p) && !p.default; })) stats.googleProfileOnly++;
    else stats.initialOnly++;

    if (photoStatus_(person).state === 'script') stats.scriptState++;
    if (readMarker_(person)) stats.withMarker++;

    // Source/default combinations seen, to make sure no case is missed.
    const shape = photos.map(function (p) {
      return ((p.metadata && p.metadata.source && p.metadata.source.type) || '?') + (p.default ? ':default' : '');
    }).join(' + ') || '(none)';
    shapes[shape] = (shapes[shape] || 0) + 1;
  });

  console.log('Stats: %s', JSON.stringify(stats, null, 2));
  console.log('Photo shapes: %s', JSON.stringify(shapes, null, 2));
  if (ignored.length) console.log('Ignored numbers (cannot normalize), examples: %s', ignored.join(' | '));
}

function testCreateContact() {
  const person = People.People.createContact({
    names: [{ givenName: TEST_NAME }],
    phoneNumbers: [{ value: TEST_NUMBER, type: 'mobile' }],
  }, { personFields: PERSON_FIELDS });
  PropertiesService.getScriptProperties().setProperty(TEST_PROPERTY, person.resourceName);
  console.log('Test contact created: %s', person.resourceName);
  console.log('Initial state: %s', JSON.stringify(photoStatus_(person)));
}

function testSetPhoto() {
  const rn = testResourceName_();
  const url = setPhoto_(rn, TEST_JPEG_BASE64, 'test-photo-id-1', TEST_NUMBER);
  console.log('Photo set, returned URL: %s', url);
  PropertiesService.getScriptProperties().setProperty(TEST_URL_PROPERTY, url);

  const person = getPerson_(rn);
  console.log('Immediate re-read, state: %s', JSON.stringify(photoStatus_(person)));
  console.log('Immediate re-read, same URL: %s', samePhotoUrl_(url, (contactPhoto_(person) || {}).url));
  console.log('clientData: %s', JSON.stringify(person.clientData || []));
  console.log('→ Open "%s" in the Contacts app and check that the marker is not visible anywhere.', TEST_NAME);
}

function testReread() {
  const rn = testResourceName_();
  const first = PropertiesService.getScriptProperties().getProperty(TEST_URL_PROPERTY);
  const person = getPerson_(rn);
  const photo = contactPhoto_(person);
  console.log('Current URL: %s', photo ? photo.url : '(no assigned photo)');
  console.log('URL set:     %s', first);
  console.log('Stable URL: %s', samePhotoUrl_(first, photo && photo.url));
  console.log('State: %s', JSON.stringify(photoStatus_(person)));
  console.log('Raw photos: %s', JSON.stringify(person.photos || []));
}

function testRollback() {
  removeScriptPhotos();
  const person = getPerson_(testResourceName_());
  console.log('After rollback, state: %s, clientData: %s',
    JSON.stringify(photoStatus_(person)), JSON.stringify(person.clientData || []));
}

function testDeleteContact() {
  const rn = testResourceName_();
  People.People.deleteContact(rn);
  PropertiesService.getScriptProperties().deleteProperty(TEST_PROPERTY);
  PropertiesService.getScriptProperties().deleteProperty(TEST_URL_PROPERTY);
  console.log('Test contact deleted: %s', rn);
}

function testResourceName_() {
  const rn = PropertiesService.getScriptProperties().getProperty(TEST_PROPERTY);
  if (!rn) throw new Error('No test contact: run testCreateContact() first.');
  return rn;
}

/** 200×200 test image (green background, white square), base64 JPEG. */
const TEST_JPEG_BASE64 = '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';
