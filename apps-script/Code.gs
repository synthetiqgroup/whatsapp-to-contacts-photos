/**
 * whatsapp-to-contacts-photos — Google side (Apps Script).
 * Rules and decisions: docs/DESIGN.md.
 *
 * People API logic:
 *   - listContacts_()       contacts with their numbers and photo state
 *   - setPhoto_()           sets a WhatsApp photo and writes the clientData marker (journaled)
 *   - recoverPendingPhotos_() finishes photo writes cut short (journal in script properties)
 *   - setPhotos_()          several setPhoto_ in one request
 *   - removePhotos_()       removes script photos that cover a Google profile photo
 *                           (REPLACE_GOOGLE_PROFILE_PHOTOS=false)
 *   - removeScriptPhotos()  rollback, run by hand from the editor
 *
 * The web app entry point (doPost, request signature check) is in WebApp.gs,
 * the dead man's switch (reportRun_, daily checkHeartbeat) in Heartbeat.gs.
 */

const MARKER_KEY = 'wa-contact-photo';
// People API cannot delete a clientData entry (an empty list, an omitted field and an empty
// value are all silently ignored), so a cleared marker is overwritten with this value.
const MARKER_CLEARED = 'none';
const PERSON_FIELDS = 'phoneNumbers,photos,clientData';
// Country code for numbers saved without one (0X…): script property DEFAULT_COUNTRY_CODE (digits, e.g. 44),
// France when unset. Numbers Google already gives in international form are not affected.
const FALLBACK_COUNTRY_CODE = '33';
// Rule 4: a Google profile photo (the person's own Google account photo) counts as "no photo" and is
// covered by the WhatsApp photo. Script property REPLACE_GOOGLE_PROFILE_PHOTOS=false keeps it instead:
// no script photo over a profile photo, and those already set are removed (the state follows the setting).
const RESOURCE_NAME_RE = /^people\/c\d+$/;
const E164_RE = /^\+[1-9]\d{7,14}$/;
const WA_PHOTO_ID_RE = /^[\w.-]{1,64}$/;
const JPEG_BASE64_PREFIX = '/9j/'; // base64 of the JPEG magic bytes FF D8 FF
const MAX_PHOTO_BASE64_LENGTH = 5 * 1024 * 1024;
const MAX_BATCH_ITEMS = 10;
const ROLLBACK_TIME_BUDGET_MS = 4 * 60 * 1000; // Apps Script stops executions after 6 minutes
const ROLLBACK_LOCK_WAIT_MS = 60 * 1000;
// Write journal: setPhoto_ notes its intent in script properties before writing, and removes it once
// the marker is written. A note left behind means the execution was cut short in between.
const PENDING_PREFIX = 'PENDING_PHOTO_';
const PENDING_MAX_AGE_MS = 24 * 3600 * 1000; // older notes are dropped: the photo is then treated as the owner's

/* ------------------------------------------------------------------ */
/* API actions (called by the web app, see WebApp.gs)                  */
/* ------------------------------------------------------------------ */

function handle_(action, params) {
  switch (action) {
    case 'ping':
      return { pong: true, time: new Date().toISOString() };
    case 'list':
      recoverPendingPhotos_();
      return { contacts: listContacts_(), settings: { replaceProfilePhotos: replaceProfilePhotos_() } };
    case 'setPhoto':
      recoverPendingPhotos_();
      return { url: setPhoto_(params.resourceName, params.jpegBase64, params.waPhotoId, params.sourceNumber) };
    case 'setPhotos':
      recoverPendingPhotos_();
      return { results: setPhotos_(params.items) };
    case 'removePhotos':
      recoverPendingPhotos_();
      return { results: removePhotos_(params.items) };
    case 'reportRun':
      return reportRun_(params); // Heartbeat.gs
    default:
      throw new Error('Unknown action: ' + action);
  }
}

/**
 * Contacts that have at least one phone number.
 * No name or other field: only what the phone side needs.
 * photo.state: 'none'   no assigned photo (only the generated initial or the Google profile photo)
 *              'mine'   photo assigned by me
 *              'script' photo set by this script
 * photo.profile: true when the person also has a Google profile photo (rule 4).
 */
function listContacts_() {
  const out = [];
  forEachConnection_(function (person) {
    const numbers = phoneNumbers_(person);
    if (numbers.length === 0) return;
    const photo = photoStatus_(person);
    if (profilePhoto_(person)) photo.profile = true;
    out.push({ resourceName: person.resourceName, numbers: numbers, photo: photo });
  });
  return out;
}

/**
 * Sets the photo, then writes the marker. Returns the URL of the new Google photo.
 * Refuses to touch a photo assigned by me (rule 3), whatever the caller asks.
 */
function setPhoto_(resourceName, jpegBase64, waPhotoId, sourceNumber) {
  validateSetPhotoParams_(resourceName, jpegBase64, waPhotoId, sourceNumber);

  const current = getPerson_(resourceName);
  if (photoStatus_(current).state === 'mine') {
    throw new Error('Photo assigned by me, not touching it: ' + resourceName);
  }
  if (!replaceProfilePhotos_() && profilePhoto_(current)) {
    throw new Error('Google profile photo kept (REPLACE_GOOGLE_PROFILE_PHOTOS=false): ' + resourceName);
  }

  // Noted before the first write: if the execution stops between the photo and the marker (time limit
  // during retries, outage), recoverPendingPhotos_() writes the marker at the next call.
  // On an error the note is kept unless the state is known to be clean: recovery checks the contact.
  const intent = { w: String(waPhotoId), n: sourceNumber, t: new Date().toISOString() };
  journalStart_(resourceName, intent);

  const person = withRetry_(function () {
    return People.People.updateContactPhoto(
      { photoBytes: jpegBase64, personFields: PERSON_FIELDS }, resourceName);
  }).person;

  const photo = contactPhoto_(person);
  if (!photo) throw new Error('No photo after update: ' + resourceName);

  try {
    writeMarker_(person, { u: photo.url, w: intent.w, n: intent.n, t: intent.t });
  } catch (err) {
    // Without a marker the photo would look like mine and never be updated again:
    // remove it, the next run will set it again.
    try {
      withRetry_(function () { return People.People.deleteContactPhoto(resourceName, {}); });
      journalEnd_(resourceName);
    } catch (cleanupErr) {
      console.error('Could not remove the unmarked photo of %s: %s', resourceName, errorMessage_(cleanupErr));
    }
    throw err;
  }
  journalEnd_(resourceName);
  return photo.url;
}

/**
 * Several setPhoto_ in one request (saves one web app round trip per photo).
 * One failing contact does not stop the others: each item gets { resourceName, ok, url | error }.
 */
function setPhotos_(items) {
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_BATCH_ITEMS) {
    throw new Error('items must be an array of 1 to ' + MAX_BATCH_ITEMS + ' photos');
  }
  return items.map(function (item) {
    const p = item || {};
    try {
      return { resourceName: p.resourceName, ok: true, url: setPhoto_(p.resourceName, p.jpegBase64, p.waPhotoId, p.sourceNumber) };
    } catch (err) {
      console.error('setPhoto failed for %s: %s', p.resourceName, errorMessage_(err));
      return { resourceName: p.resourceName, ok: false, error: errorMessage_(err) };
    }
  });
}

/**
 * REPLACE_GOOGLE_PROFILE_PHOTOS=false: removes the script photos that cover a Google profile photo.
 * Checked again on the current contact: only a photo set by the script (marker and same URL), and only while
 * the profile photo is still there (the person may have removed it). The marker is cleared, as in the rollback.
 * One result per contact: { resourceName, ok, error? }.
 */
function removePhotos_(items) {
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_BATCH_ITEMS) {
    throw new Error('items must be an array of 1 to ' + MAX_BATCH_ITEMS + ' contacts');
  }
  return items.map(function (resourceName) {
    try {
      if (!RESOURCE_NAME_RE.test(String(resourceName))) throw new Error('Invalid resourceName');
      if (replaceProfilePhotos_()) throw new Error('REPLACE_GOOGLE_PROFILE_PHOTOS is not false');
      let person = getPerson_(resourceName);
      if (photoStatus_(person).state !== 'script') throw new Error('Not a photo set by the script');
      if (!profilePhoto_(person)) throw new Error('No Google profile photo any more: WhatsApp photo kept');
      person = withRetry_(function () {
        return People.People.deleteContactPhoto(resourceName, { personFields: PERSON_FIELDS });
      }).person;
      writeMarker_(person, null);
      return { resourceName: resourceName, ok: true };
    } catch (err) {
      console.error('removePhoto failed for %s: %s', resourceName, errorMessage_(err));
      return { resourceName: resourceName, ok: false, error: errorMessage_(err) };
    }
  });
}

function validateSetPhotoParams_(resourceName, jpegBase64, waPhotoId, sourceNumber) {
  if (!RESOURCE_NAME_RE.test(String(resourceName))) throw new Error('Invalid resourceName');
  if (typeof jpegBase64 !== 'string' || jpegBase64.indexOf(JPEG_BASE64_PREFIX) !== 0) {
    throw new Error('Photo must be a base64-encoded JPEG');
  }
  if (jpegBase64.length > MAX_PHOTO_BASE64_LENGTH) throw new Error('Photo too large');
  if (!WA_PHOTO_ID_RE.test(String(waPhotoId))) throw new Error('Invalid WhatsApp photo id');
  if (!E164_RE.test(String(sourceNumber))) throw new Error('Invalid source number');
}

/* ------------------------------------------------------------------ */
/* Rollback — run by hand from the editor (Run button)                 */
/* ------------------------------------------------------------------ */

/**
 * Removes the photos set by the script (marker present and same URL) and clears every marker.
 * Photos assigned by me are never touched. One failing contact does not stop the others.
 * Stops before the Apps Script time limit: run again until "remaining: 0 · failed: 0".
 */
function removeScriptPhotos() {
  // Same lock as the web app: a phone run waits (then gets "busy") instead of writing
  // to the same contacts at the same time.
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(ROLLBACK_LOCK_WAIT_MS)) {
    console.log('A phone run is using the web app: try again in a few minutes.');
    return null;
  }
  try {
    return removeScriptPhotosLocked_();
  } finally {
    lock.releaseLock();
  }
}

function removeScriptPhotosLocked_() {
  const deadline = Date.now() + ROLLBACK_TIME_BUDGET_MS;
  const counts = { removed: 0, cleared: 0, failed: 0, remaining: 0 };
  recoverPendingPhotos_(); // a photo left without its marker gets it, so it is removed below

  forEachConnection_(function (listed) {
    if (!readMarker_(listed)) return;
    if (Date.now() > deadline) { counts.remaining++; return; }
    try {
      // Re-read: list results can lag behind recent writes (stale etag or marker).
      let person = getPerson_(listed.resourceName);
      if (!readMarker_(person)) return;
      if (photoStatus_(person).state === 'script') {
        person = withRetry_(function () {
          return People.People.deleteContactPhoto(person.resourceName, { personFields: PERSON_FIELDS });
        }).person;
        counts.removed++;
      }
      writeMarker_(person, null);
      counts.cleared++;
    } catch (err) {
      counts.failed++;
      console.error('Rollback failed for %s: %s', listed.resourceName, errorMessage_(err));
    }
  });

  console.log('Photos removed: %s · markers cleared: %s · failed: %s · remaining: %s',
    counts.removed, counts.cleared, counts.failed, counts.remaining);
  if (counts.remaining > 0 || counts.failed > 0) console.log('Not finished: run removeScriptPhotos again.');
  return counts;
}

/* ------------------------------------------------------------------ */
/* Write journal                                                       */
/* ------------------------------------------------------------------ */

function journalStart_(resourceName, intent) {
  PropertiesService.getScriptProperties().setProperty(PENDING_PREFIX + resourceName, JSON.stringify(intent));
}

function journalEnd_(resourceName) {
  PropertiesService.getScriptProperties().deleteProperty(PENDING_PREFIX + resourceName);
}

/**
 * Finishes the photo writes cut short. For each note left by setPhoto_:
 *   - the contact has an assigned photo without our marker → it is the photo being written: marker written;
 *   - no assigned photo, or our marker already there → nothing was left half done: note dropped;
 *   - note older than 24 h → dropped without touching the contact (the owner may have set a photo since).
 * A contact that cannot be read keeps its note for the next call. Runs under the web app or rollback lock.
 */
function recoverPendingPhotos_(now) {
  now = typeof now === 'number' ? now : Date.now();
  const props = PropertiesService.getScriptProperties();
  const all = props.getProperties();
  const counts = { completed: 0, dropped: 0, failed: 0 };
  Object.keys(all).forEach(function (key) {
    if (key.indexOf(PENDING_PREFIX) !== 0) return;
    const resourceName = key.slice(PENDING_PREFIX.length);
    let intent;
    try { intent = JSON.parse(all[key]); } catch (err) { intent = null; }
    const age = intent ? now - Date.parse(intent.t) : NaN;
    if (!intent || !(age >= 0 && age <= PENDING_MAX_AGE_MS)) {
      console.warn('Unfinished photo write of %s too old or unreadable: left as is', resourceName);
      props.deleteProperty(key);
      counts.dropped++;
      return;
    }
    try {
      const person = getPerson_(resourceName);
      const photo = contactPhoto_(person);
      if (photo && photoStatus_(person).state !== 'script') {
        writeMarker_(person, { u: photo.url, w: intent.w, n: intent.n, t: intent.t });
        console.log('Unfinished photo write of %s completed: marker written', resourceName);
        counts.completed++;
      } else {
        counts.dropped++;
      }
      props.deleteProperty(key);
    } catch (err) {
      counts.failed++;
      console.error('Could not finish the photo write of %s: %s', resourceName, errorMessage_(err));
    }
  });
  return counts;
}

/* ------------------------------------------------------------------ */
/* Photos and marker                                                   */
/* ------------------------------------------------------------------ */

/** Photo assigned to the contact (source CONTACT), ignoring the generated initial and the Google profile photo. */
function contactPhoto_(person) {
  return (person.photos || []).find(function (p) {
    return !p.default && p.metadata && p.metadata.source && p.metadata.source.type === 'CONTACT';
  }) || null;
}

function photoStatus_(person) {
  const photo = contactPhoto_(person);
  if (!photo) return { state: 'none' };
  const marker = readMarker_(person);
  if (marker && samePhotoUrl_(marker.u, photo.url)) {
    return { state: 'script', waPhotoId: marker.w, sourceNumber: marker.n };
  }
  return { state: 'mine' };
}

/** The person's own Google profile photo (source PROFILE, not the generated initial), or null. */
function profilePhoto_(person) {
  return (person.photos || []).find(function (p) {
    return !p.default && p.metadata && p.metadata.source && p.metadata.source.type === 'PROFILE';
  }) || null;
}

let replaceProfilePhotos_cache_ = null; // read once per execution
function replaceProfilePhotos_() {
  if (replaceProfilePhotos_cache_ === null) {
    const v = PropertiesService.getScriptProperties().getProperty('REPLACE_GOOGLE_PROFILE_PHOTOS');
    replaceProfilePhotos_cache_ = String(v || '').trim().toLowerCase() !== 'false';
  }
  return replaceProfilePhotos_cache_;
}

/** Compares two Google photo URLs, ignoring the size suffix (=s100, =s1600…). */
function samePhotoUrl_(a, b) {
  if (!a || !b) return false;
  const strip = function (u) { return String(u).replace(/=[^/]*$/, ''); };
  return strip(a) === strip(b);
}

/** The marker object, or null when absent, cleared or unreadable. */
function readMarker_(person) {
  const entry = (person.clientData || []).find(function (d) { return d.key === MARKER_KEY; });
  if (!entry) return null;
  try {
    const marker = JSON.parse(entry.value);
    return marker && typeof marker === 'object' && marker.u ? marker : null;
  } catch (err) {
    return null;
  }
}

/**
 * Replaces the marker (or clears it when marker is null), keeping other apps' clientData.
 * On an etag conflict (contact changed in between), re-reads the contact and tries once more.
 */
function writeMarker_(person, marker) {
  try {
    return updateMarker_(person, marker);
  } catch (err) {
    if (!/etag/i.test(errorMessage_(err))) throw err;
    return updateMarker_(getPerson_(person.resourceName), marker);
  }
}

function updateMarker_(person, marker) {
  const data = (person.clientData || [])
    .filter(function (d) { return d.key !== MARKER_KEY; })
    .map(function (d) { return { key: d.key, value: d.value }; });
  data.push({ key: MARKER_KEY, value: marker ? JSON.stringify(marker) : MARKER_CLEARED });

  return withRetry_(function () {
    return People.People.updateContact(
      { etag: person.etag, clientData: data },
      person.resourceName,
      { updatePersonFields: 'clientData', personFields: PERSON_FIELDS });
  });
}

/* ------------------------------------------------------------------ */
/* Phone numbers                                                       */
/* ------------------------------------------------------------------ */

/** E.164 numbers, in the contact's order, without duplicates. */
function phoneNumbers_(person) {
  const seen = {};
  const out = [];
  (person.phoneNumbers || []).forEach(function (p) {
    const n = normalizeNumber_(p.canonicalForm || p.value);
    if (n && !seen[n]) { seen[n] = true; out.push(n); }
  });
  return out;
}

/**
 * E.164 or null. Google often provides canonicalForm; otherwise, with country code CC:
 * 00… → +…, 0X… → +CCX…, and in France only 9 bare digits → +33…. Anything else is ambiguous and ignored.
 */
function normalizeNumber_(raw, countryCode) {
  if (!raw) return null;
  const cc = countryCode || defaultCountryCode_();
  let s = String(raw).replace(/[^\d+]/g, '');
  if (s.indexOf('00') === 0) s = '+' + s.slice(2);
  else if (s.indexOf('0') === 0) s = '+' + cc + s.slice(1);
  else if (cc === '33' && /^\d{9}$/.test(s)) s = '+' + cc + s;
  return E164_RE.test(s) ? s : null;
}

let countryCode_ = null; // read once per execution
function defaultCountryCode_() {
  if (countryCode_ === null) {
    const v = PropertiesService.getScriptProperties().getProperty('DEFAULT_COUNTRY_CODE');
    countryCode_ = /^[1-9]\d{0,2}$/.test(v || '') ? v : FALLBACK_COUNTRY_CODE;
  }
  return countryCode_;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function getPerson_(resourceName) {
  return withRetry_(function () {
    return People.People.get(resourceName, { personFields: PERSON_FIELDS });
  });
}

function forEachConnection_(fn) {
  let pageToken;
  do {
    const res = withRetry_(function () {
      return People.People.Connections.list('people/me', {
        personFields: PERSON_FIELDS,
        pageSize: 1000,
        pageToken: pageToken,
      });
    });
    (res.connections || []).forEach(fn);
    pageToken = res.nextPageToken;
  } while (pageToken);
}

const RETRYABLE_ERROR_RE =
  /\b(429|500|502|503|504)\b|RESOURCE_EXHAUSTED|UNAVAILABLE|quota exceeded|rate limit|backend error|internal error|currently unavailable|try again later/i;

/** Retries on quota or transient server errors (waits 5 s, 10 s, 20 s, 40 s). */
function withRetry_(fn) {
  for (let attempt = 1; ; attempt++) {
    try {
      return fn();
    } catch (err) {
      if (!RETRYABLE_ERROR_RE.test(errorMessage_(err)) || attempt >= 5) throw err;
      Utilities.sleep(5000 * Math.pow(2, attempt - 1));
    }
  }
}

function errorMessage_(err) {
  return String((err && err.message) || err);
}
