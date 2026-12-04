/**
 * whatsapp-to-contacts-photos — côté Google (Apps Script).
 * Règles et décisions : docs/DESIGN.md.
 *
 * Ce fichier contient la logique People API :
 *   - listContacts_()       → contacts avec numéros et état de la photo
 *   - setPhoto_()           → pose une photo WhatsApp + marqueur clientData
 *   - removeScriptPhotos()  → retour arrière, à lancer depuis l'éditeur
 *
 * La web app (doPost + vérification de signature) viendra dans une étape suivante :
 * tant qu'elle n'existe pas, rien n'est exposé.
 */

const MARKER_KEY = 'wa-contact-photo';
const MARKER_CLEARED = 'aucun';
const PERSON_FIELDS = 'phoneNumbers,photos,clientData';
const DEFAULT_COUNTRY_CODE = '33';
const RESOURCE_NAME_RE = /^people\/c\d+$/;

/* ------------------------------------------------------------------ */
/* Actions de l'API (appelées par la future web app)                   */
/* ------------------------------------------------------------------ */

function handle_(action, params) {
  switch (action) {
    case 'list':
      return { contacts: listContacts_() };
    case 'setPhoto':
      return { url: setPhoto_(params.resourceName, params.jpegBase64, params.waPhotoId, params.sourceNumber) };
    default:
      throw new Error('Action inconnue : ' + action);
  }
}

/**
 * Contacts du compte ayant au moins un numéro.
 * Pas de nom ni d'autre champ : seulement ce dont Termux a besoin.
 * photo.state : 'none' (aucune photo assignée, ou seulement la photo de profil Google),
 *               'mine' (photo assignée par moi), 'script' (photo posée par le script).
 */
function listContacts_() {
  const out = [];
  forEachConnection_(function (person) {
    const numbers = phoneNumbers_(person);
    if (numbers.length === 0) return;
    out.push({ resourceName: person.resourceName, numbers: numbers, photo: photoStatus_(person) });
  });
  return out;
}

/**
 * Pose la photo puis écrit le marqueur. Renvoie l'URL de la nouvelle photo Google.
 * Refuse de toucher une photo assignée par moi (règle 3), même si Termux le demande.
 */
function setPhoto_(resourceName, jpegBase64, waPhotoId, sourceNumber) {
  if (!RESOURCE_NAME_RE.test(String(resourceName))) throw new Error('resourceName invalide');
  if (!jpegBase64) throw new Error('Image manquante');
  if (!waPhotoId) throw new Error('Identifiant de photo WhatsApp manquant');

  const before = withRetry_(function () {
    return People.People.get(resourceName, { personFields: PERSON_FIELDS });
  });
  if (photoStatus_(before).state === 'mine') {
    throw new Error('Photo assignée par moi, on n\'y touche pas : ' + resourceName);
  }

  const person = withRetry_(function () {
    return People.People.updateContactPhoto(
      { photoBytes: jpegBase64, personFields: PERSON_FIELDS }, resourceName);
  }).person;

  const photo = contactPhoto_(person);
  if (!photo) throw new Error('Photo absente après mise à jour : ' + resourceName);

  try {
    writeMarker_(person, {
      u: photo.url,
      w: String(waPhotoId),
      n: String(sourceNumber || ''),
      t: new Date().toISOString(),
    });
  } catch (err) {
    // Sans marqueur, la photo passerait pour « la mienne » et ne serait plus jamais mise à jour :
    // on la retire, le prochain passage la reposera.
    withRetry_(function () { return People.People.deleteContactPhoto(resourceName, {}); });
    throw err;
  }
  return photo.url;
}

/* ------------------------------------------------------------------ */
/* Retour arrière — à lancer à la main depuis l'éditeur (Exécuter)     */
/* ------------------------------------------------------------------ */

/**
 * Supprime les photos posées par le script (marqueur présent et URL identique) et efface
 * tous les marqueurs. Les photos assignées par moi ne sont jamais touchées.
 * S'arrête avant la limite d'exécution d'Apps Script : relancer jusqu'à « restant : 0 ».
 */
function removeScriptPhotos() {
  const deadline = Date.now() + 5 * 60 * 1000;
  let removed = 0, cleared = 0, remaining = 0;

  forEachConnection_(function (person) {
    if (!readMarker_(person)) return;
    if (Date.now() > deadline) { remaining++; return; }

    let current = person;
    if (photoStatus_(person).state === 'script') {
      current = withRetry_(function () {
        return People.People.deleteContactPhoto(person.resourceName, { personFields: PERSON_FIELDS });
      }).person;
      removed++;
    }
    writeMarker_(current, null);
    cleared++;
  });

  console.log('Photos supprimées : %s · marqueurs effacés : %s · restant : %s', removed, cleared, remaining);
  if (remaining > 0) console.log('Limite de temps atteinte : relancer removeScriptPhotos.');
}

/* ------------------------------------------------------------------ */
/* Photos et marqueur                                                  */
/* ------------------------------------------------------------------ */

/** Photo assignée à la fiche (source CONTACT), en ignorant l'initiale générée et la photo de profil Google. */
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

/** Compare deux URL de photo Google en ignorant le suffixe de taille (=s100, =s1600…). */
function samePhotoUrl_(a, b) {
  if (!a || !b) return false;
  const strip = function (u) { return String(u).replace(/=[^/]*$/, ''); };
  return strip(a) === strip(b);
}

function readMarker_(person) {
  const entry = (person.clientData || []).find(function (d) { return d.key === MARKER_KEY; });
  if (!entry) return null;
  try {
    const m = JSON.parse(entry.value);
    return m && typeof m === 'object' && m.u ? m : null;
  } catch (err) {
    return null;
  }
}

/** Remplace le marqueur (ou l'efface si marker est null) en conservant le clientData des autres applis. */
function writeMarker_(person, marker) {
  const data = (person.clientData || [])
    .filter(function (d) { return d.key !== MARKER_KEY; })
    .map(function (d) { return { key: d.key, value: d.value }; });
  // People API n'efface pas une entrée clientData (liste vide, champ omis ou valeur vide : ignorés).
  // Pour « effacer » le marqueur, on écrit une valeur qui n'est pas un marqueur valide.
  data.push({ key: MARKER_KEY, value: marker ? JSON.stringify(marker) : MARKER_CLEARED });

  return withRetry_(function () {
    return People.People.updateContact(
      { etag: person.etag, clientData: data },
      person.resourceName,
      { updatePersonFields: 'clientData', personFields: PERSON_FIELDS });
  });
}

/* ------------------------------------------------------------------ */
/* Numéros                                                             */
/* ------------------------------------------------------------------ */

/** Numéros en E.164, dans l'ordre de la fiche, sans doublon. */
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
 * E.164 ou null. Google fournit souvent canonicalForm ; sinon :
 * 00… → +…, 0X… → +33X…, 9 chiffres nus → +33…. Le reste est jugé ambigu et ignoré.
 */
function normalizeNumber_(raw) {
  if (!raw) return null;
  let s = String(raw).replace(/[^\d+]/g, '');
  if (s.indexOf('00') === 0) s = '+' + s.slice(2);
  else if (s.indexOf('0') === 0) s = '+' + DEFAULT_COUNTRY_CODE + s.slice(1);
  else if (/^\d{9}$/.test(s)) s = '+' + DEFAULT_COUNTRY_CODE + s;
  return /^\+[1-9]\d{7,14}$/.test(s) ? s : null;
}

/* ------------------------------------------------------------------ */
/* Outils                                                              */
/* ------------------------------------------------------------------ */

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

/** Réessaie sur dépassement de quota ou erreur serveur passagère (attente 5 s, 10 s, 20 s, 40 s). */
function withRetry_(fn) {
  for (let attempt = 1; ; attempt++) {
    try {
      return fn();
    } catch (err) {
      const msg = String((err && err.message) || err);
      const retryable = /429|RESOURCE_EXHAUSTED|quota|rate limit|500|502|503|backend error/i.test(msg);
      if (!retryable || attempt >= 5) throw err;
      Utilities.sleep(5000 * Math.pow(2, attempt - 1));
    }
  }
}
