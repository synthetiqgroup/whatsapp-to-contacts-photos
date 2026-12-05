// One run: compares Google Contacts with WhatsApp profile photos and sets the missing or changed ones.
// Rules: docs/DESIGN.md ("Business rules" and "Cases table").
// Pure orchestration: WhatsApp, Google and downloads are passed in, so it is testable without them.
import { legacyNumbers } from './legacy-numbers.js';

export const WA_LOOKUP_BATCH = 50;
export const WA_PAUSE_MS = 500; // between two profile photo requests
export const GOOGLE_PAUSE_MS = 2_000; // between two batches of photo writes
export const BATCH_SIZE = 5; // photos per web app request
const MAX_REQUEST_BASE64 = 4.5 * 1024 * 1024; // the web app refuses bodies over 6 MB
export const MAX_CONSECUTIVE_FAILURES = 3; // then the run stops: something is wrong for every contact
const MAX_JPEG_BYTES = 3.5 * 1024 * 1024; // Apps Script refuses more than 5 MB of base64

/**
 * What to do for one contact, given its Google state and the WhatsApp photo retained for it
 * (first number of the contact, in order, that has a photo; null when none has one).
 */
export function decide(photoState, chosen) {
  if (photoState.state === 'mine') return 'mine'; // rule 3: never touched
  if (!chosen) return photoState.state === 'script' ? 'keep' : 'no-photo'; // rule 7
  if (photoState.state === 'none') return 'set'; // includes a script photo I deleted (rule 8)
  if (photoState.waPhotoId === chosen.id && photoState.sourceNumber === chosen.number) return 'unchanged';
  return 'update';
}

/**
 * Rule 4 when REPLACE_GOOGLE_PROFILE_PHOTOS=false: a contact with a Google profile photo keeps it.
 * 'remove' (a script photo covers it), 'profile' (nothing to do), or null (rule 4 does not decide).
 */
export function decideProfile(photoState, settings) {
  if (settings?.replaceProfilePhotos !== false || !photoState.profile || photoState.state === 'mine') return null;
  return photoState.state === 'script' ? 'remove' : 'profile';
}

/**
 * @param deps.listContacts   () => { contacts: [{ resourceName, numbers, photo: { state, profile?, waPhotoId?,
 *                            sourceNumber? } }], settings: { replaceProfilePhotos } } (or the contacts array alone)
 * @param deps.openWhatsApp   () => { lookup(numbers) => Map(number → jid), fetchPhoto(jid) => { url, id } | null, close() }
 * @param deps.download       (url) => Buffer
 * @param deps.setPhotos      ([{ resourceName, jpegBase64, waPhotoId, sourceNumber }]) => [{ ok, error? }] (same order)
 * @param deps.removePhotos   ([resourceName]) => [{ ok, error? }] (same order)
 * @param deps.sleep          (ms) => Promise
 * @param deps.log            (line) => void   (never given phone numbers)
 * @param options.dryRun      decide everything, write nothing
 * @param options.limit       at most this many photo writes (set + update + remove)
 */
export async function runSync(deps, { dryRun = false, limit = Infinity } = {}) {
  const { listContacts, openWhatsApp, download, setPhotos, removePhotos, sleep, log } = deps;
  const counts = {
    contacts: 0, mine: 0, noPhoto: 0, kept: 0, unchanged: 0, profileKept: 0,
    set: 0, updated: 0, removed: 0, failed: 0, skippedByLimit: 0, waRequests: 0, viaFormerNumber: 0,
  };

  const listed = await listContacts();
  const contacts = Array.isArray(listed) ? listed : listed.contacts;
  const settings = (!Array.isArray(listed) && listed.settings) || {};
  counts.contacts = contacts.length;
  const actions = [];
  const candidates = [];
  for (const contact of contacts) {
    if (contact.photo.state === 'mine') { counts.mine++; continue; }
    const profileAction = decideProfile(contact.photo, settings); // no WhatsApp lookup needed for these
    if (profileAction === 'remove') actions.push({ action: 'remove', contact });
    else if (profileAction === 'profile') counts.profileKept++;
    else candidates.push(contact);
  }
  log(`Google: ${contacts.length} contacts, ${contacts.length - counts.mine} without a photo of mine` +
    (settings.replaceProfilePhotos === false ? ' (Google profile photos kept)' : ''));

  // WhatsApp part: only what is needed, then the session is closed before any Google write.
  const wa = await openWhatsApp();
  try {
    // Former numbers of renumbered countries (src/legacy-numbers.js) are checked in the same lookups.
    const current = new Set(candidates.flatMap((c) => c.numbers));
    const former = new Set([...current].flatMap((n) => legacyNumbers(n)).filter((n) => !current.has(n)));
    const numbers = [...current, ...former];
    const jids = new Map();
    for (let i = 0; i < numbers.length; i += WA_LOOKUP_BATCH) {
      for (const [number, jid] of await wa.lookup(numbers.slice(i, i + WA_LOOKUP_BATCH))) jids.set(number, jid);
    }
    const formerFound = [...former].filter((n) => jids.has(n)).length;
    log(`WhatsApp: ${[...current].filter((n) => jids.has(n)).length} of ${current.size} numbers have an account` +
      (former.size ? `; former numbers (renumbered countries): ${formerFound} of ${former.size}` : ''));

    const photos = new Map(); // number → { url, id } | null; one request per number (rule 11)
    const photoOf = async (number) => {
      if (!photos.has(number)) {
        if (counts.waRequests > 0) await sleep(WA_PAUSE_MS);
        counts.waRequests++;
        const photo = await wa.fetchPhoto(jids.get(number));
        photos.set(number, photo && photo.id ? photo : null);
        if (photo && !photo.id) log('WhatsApp photo without an id: ignored (cannot detect changes)');
      }
      return photos.get(number);
    };

    for (const contact of candidates) {
      let chosen = null;
      for (const number of contact.numbers) { // rule 2: first number, in the contact's order, with a photo
        // Rule 12: a current number without an account is replaced by its former number(s), if any has one.
        const tries = jids.has(number) ? [number] : legacyNumbers(number).filter((n) => jids.has(n));
        for (const n of tries) {
          const photo = await photoOf(n);
          if (photo) { chosen = { number: n, ...photo }; break; }
        }
        if (chosen) {
          if (chosen.number !== number) counts.viaFormerNumber++;
          break;
        }
      }
      const action = decide(contact.photo, chosen);
      if (action === 'no-photo') counts.noPhoto++;
      else if (action === 'keep') counts.kept++;
      else if (action === 'unchanged') counts.unchanged++;
      else actions.push({ action, contact, chosen });
    }
  } finally {
    await wa.close();
  }

  const by = (name) => actions.filter((a) => a.action === name).length;
  log(`Plan: ${by('set')} to set, ${by('update')} to update, ${counts.unchanged} unchanged, ` +
    `${counts.kept} kept (no WhatsApp photo any more), ${counts.noPhoto} without a WhatsApp photo` +
    (settings.replaceProfilePhotos === false
      ? `, ${by('remove')} to remove and ${counts.profileKept} left as is (Google profile photo kept)` : ''));

  if (dryRun) {
    return { counts, planned: actions.map((a) => ({ action: a.action, resourceName: a.contact.resourceName })) };
  }

  const todo = actions.slice(0, limit);
  counts.skippedByLimit = actions.length - todo.length;
  let consecutiveFailures = 0;
  let handled = 0;
  const fail = (contact, message) => {
    counts.failed++;
    consecutiveFailures++;
    log(`Failed for ${contact.resourceName}: ${message}`);
    if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      const left = todo.length - handled;
      throw Object.assign(new Error(`${consecutiveFailures} failures in a row, run stopped (${left} left)`), { counts });
    }
  };

  // Removals first (rule 4, REPLACE_GOOGLE_PROFILE_PHOTOS=false): no download, one request per batch.
  const removals = todo.filter((a) => a.action === 'remove');
  const photoWrites = todo.filter((a) => a.action !== 'remove');
  for (let i = 0; i < removals.length; i += BATCH_SIZE) {
    if (i > 0) await sleep(GOOGLE_PAUSE_MS);
    const group = removals.slice(i, i + BATCH_SIZE);
    let results;
    try {
      results = await removePhotos(group.map((a) => a.contact.resourceName));
    } catch (err) {
      results = group.map(() => ({ ok: false, error: err.message }));
    }
    group.forEach((item, k) => {
      handled++;
      if (results?.[k]?.ok) { counts.removed++; consecutiveFailures = 0; } else fail(item.contact, results?.[k]?.error || 'no result');
    });
  }
  if (removals.length && photoWrites.length) await sleep(GOOGLE_PAUSE_MS);

  for (let i = 0; i < photoWrites.length; i += BATCH_SIZE) {
    if (i > 0) await sleep(GOOGLE_PAUSE_MS);
    const ready = [];
    for (const item of photoWrites.slice(i, i + BATCH_SIZE)) {
      try {
        const jpeg = checkJpeg(await download(item.chosen.url));
        ready.push({
          item,
          params: {
            resourceName: item.contact.resourceName,
            jpegBase64: jpeg.toString('base64'),
            waPhotoId: String(item.chosen.id),
            sourceNumber: item.chosen.number,
          },
        });
      } catch (err) {
        handled++;
        fail(item.contact, err.message);
      }
    }
    for (const group of groupBySize(ready)) {
      let results;
      try {
        results = await setPhotos(group.map((r) => r.params));
      } catch (err) {
        results = group.map(() => ({ ok: false, error: err.message }));
      }
      group.forEach(({ item }, k) => {
        handled++;
        const result = results?.[k];
        if (result?.ok) {
          counts[item.action === 'set' ? 'set' : 'updated']++;
          consecutiveFailures = 0;
        } else {
          fail(item.contact, result?.error || 'no result');
        }
      });
    }
  }
  return { counts };
}

/** Splits ready photos into requests that stay under the web app body limit. */
function groupBySize(ready) {
  const groups = [];
  let current = [];
  let size = 0;
  for (const r of ready) {
    const len = r.params.jpegBase64.length;
    if (current.length > 0 && size + len > MAX_REQUEST_BASE64) {
      groups.push(current);
      current = [];
      size = 0;
    }
    current.push(r);
    size += len;
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

export function checkJpeg(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) {
    throw new Error('Downloaded photo is not a JPEG');
  }
  if (buf.length > MAX_JPEG_BYTES) throw new Error(`Downloaded photo too large (${buf.length} bytes)`);
  return buf;
}

/** Downloads a WhatsApp photo (CDN URL), with one retry. */
export async function downloadPhoto(url, { fetchImpl = fetch, timeoutMs = 30_000 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`photo download: HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}
