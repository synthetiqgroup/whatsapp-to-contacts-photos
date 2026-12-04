# Conception — whatsapp-to-contacts-photos

Utiliser la photo de profil WhatsApp d'un contact comme photo dans Google Contacts,
quand il en a une et que le contact n'a pas de photo assignée par moi.
Tout tourne sur mon téléphone (Termux) et sur mon compte Google (Apps Script) :
aucun service tiers, aucune appli dédiée.

## Architecture

```
Téléphone Android                                Compte Google
┌──────────────────────────────┐                 ┌──────────────────────────┐
│ Termux                       │   HTTPS signé   │ Apps Script (web app)    │
│  Node + Baileys ─────────────┼────────────────►│  service People avancé   │
│   │  (appareil lié WhatsApp) │                 │   ├ liste des numéros    │
│   │                          │                 │   └ mise à jour photo    │
│  Termux:API                  │                 └────────────┬─────────────┘
│   ├ termux-keystore (clé HW) │                              │
│   ├ termux-job-scheduler     │                 Google Contacts (sync)
│   ├ termux-notification      │                              │
│   └ termux-dialog (menu)     │◄─────────────────────────────┘
└──────────────────────────────┘     photos stockées localement par Android
```

## Applis et paquets

| Élément | Source | Version de référence |
|---|---|---|
| Termux (`com.termux`) | F-Droid (dépôt principal) | 0.118.3 (1002) |
| Termux:API (`com.termux.api`) | F-Droid (dépôt principal) | 0.53.0 (1002) |
| Paquets Termux | `pkg install nodejs-lts git openssh termux-api` | Node 24.23 (Termux, 2026-12-04) ; Mac de dev aligné sur `node@24` (Homebrew) |
| Baileys | npm `baileys` (sans dépendances optionnelles : `legacy-peer-deps`) | 7.0.2 |

Ne pas mélanger les sources (Play Store, GitHub, IzzyOnDroid) : même `sharedUserId`.
Hors périmètre : Termux:Widget, Tasker, Termux:GUI (pas sur F-Droid), Termux Vault.

## Règles métier

1. Contacts concernés : contacts du **compte Google** (pas SIM ni « appareil ») présents **aussi** sur WhatsApp
   (correspondance par numéro normalisé E.164, numéros sans indicatif lus comme FR).
2. **Plusieurs numéros sur WhatsApp** : on parcourt les numéros dans l'ordre de la fiche et on retient
   le **premier qui a une photo**. Le numéro source est mémorisé ; s'il perd sa photo et qu'un autre en a une, on bascule.
3. Contact avec une photo **assignée par moi** (photo de source CONTACT non posée par le script) → on n'y touche jamais.
4. **Photo de profil Google** (source PROFILE, affichée sans être assignée à la fiche) → comptée comme « pas de photo » :
   on l'écrase par la photo WhatsApp (plus souvent à jour).
   La distinction ne dépend pas du marqueur : People API indique la source de chaque photo
   (`photos[].metadata.source.type` = `CONTACT` ou `PROFILE`, `default: true` pour l'initiale générée).
   Seule une photo `CONTACT` compte comme photo ; le marqueur départage ensuite « la mienne » et « celle du script ».
5. Le script reconnaît ses propres photos grâce à un **marqueur invisible** dans la fiche Google
   (`clientData`, clé `wa-contact-photo`, non affiché dans Contacts) : URL de la photo Google posée,
   identifiant de la photo WhatsApp, numéro source. Photo actuelle ≠ URL du marqueur → c'est la mienne.
   L'état vit dans le compte Google : il survit à une réinstallation de Termux ou à un changement de téléphone.
   L'image elle-même n'est jamais modifiée (pas de filigrane ni de métadonnées ajoutées).
6. Détection des changements : identifiant de photo renvoyé par la requête de photo de profil WhatsApp
   (Baileys le jette ; faire la requête brute pour le récupérer). Téléchargement et envoi seulement si l'identifiant
   ou le numéro source a changé.
7. Contact sans photo WhatsApp (sur aucun numéro, ou photo masquée pour moi) → **on ne fait rien** ;
   si une photo du script est en place, **on garde la dernière**.
8. Photo posée par le script puis supprimée par moi dans Contacts → **le script la remet**.
9. Résolution : photo WhatsApp complète (~640 px), pas la miniature.
   L'appli Contacts d'Android affiche d'abord une miniature et récupère la haute résolution un peu plus tard
   (constaté le 2026-12-04 : quelques secondes après, photos nettes).
10. Seuls le champ photo et le marqueur `clientData` sont modifiés (jamais le reste de la fiche :
    anniversaires, notes, etc. intacts).
11. Même numéro sur deux fiches → les deux reçoivent la même photo.

### Tableau des cas

| Photo dans Contacts | Photo WhatsApp retenue | Action |
|---|---|---|
| Aucune ou photo de profil Google | Aucune | Rien |
| Aucune ou photo de profil Google | Photo | Poser la photo + marqueur |
| La mienne | Peu importe | Rien |
| Celle du script | Aucune | Garder |
| Celle du script | Même identifiant, même numéro | Rien |
| Celle du script | Identifiant ou numéro changé | Mettre à jour |
| Celle du script remplacée par la mienne | Peu importe | C'est la mienne → rien |

## Retour arrière

- Fonction Apps Script `removeScriptPhotos`, lancée **à la main depuis l'éditeur** (bouton Exécuter) :
  pas exposée par la web app, pas besoin de Termux ni de WhatsApp.
- Supprime **uniquement les photos posées par le script** (marqueur présent et URL identique à la photo actuelle),
  puis efface les marqueurs. Les photos posées par moi ne sont jamais touchées.
  People API ne sait pas supprimer une entrée `clientData` (liste vide, champ omis ou valeur vide sont ignorés) :
  « effacer » le marqueur = lui donner la valeur `none`, qui n'est pas un marqueur valide.
- Un contact en erreur n'arrête pas les autres (erreur notée dans le journal).
- Relançable sans risque : si le quota d'écriture People API ou la limite d'exécution Apps Script coupe le traitement,
  une nouvelle exécution reprend là où il en était (seuls les contacts encore marqués sont traités).
- Irréversible, sauf via Google Contacts → Paramètres → « Annuler les modifications » (jusqu'à 30 jours).

## Planification

- `termux-job-scheduler` lance un passage **tous les 3 jours** (intervalle fixe, persisté au redémarrage,
  uniquement avec réseau). Pas de logique de rattrapage : un passage raté attend le suivant.
- Petite pause entre les requêtes WhatsApp (0,5 s) et entre deux paquets d'écritures Google (2 s).
- Android impose une période de 15 min minimum (`termux-job-scheduler`, JobScheduler) : utilisé seulement pour les tests.
- Déroulé d'un passage (`termux/src/sync.js`) : `list` → numéros des fiches sans photo à moi → `onWhatsApp` par lots
  de 50 → photo de profil numéro par numéro, dans l'ordre de chaque fiche, en s'arrêtant au premier qui a une photo
  (une seule requête par numéro) → **fermeture de WhatsApp** → téléchargement et `setPhotos` par paquets de 5 photos
  (un seul aller-retour vers la web app par paquet, ~2,5 s chacun ; paquet découpé si les photos dépassent 4,5 Mo). Une fiche en échec n'arrête pas les autres ; 3 échecs de suite arrêtent le passage.
- Options : `--dry-run` (rien n'est écrit), `--limit N` (au plus N écritures de photo).
- Retour arrière et passage du téléphone ne se chevauchent pas : `removeScriptPhotos` prend le verrou de la web app.

## Session WhatsApp

- **Permanente**, liée une fois par **code d'appairage** (pas de QR).
- Nom d'appareil : « Google Chrome (Ubuntu) » (préréglage standard ; un nom personnalisé fait refuser le code d'appairage).
  Le journal des passages permet de reconnaître cet appareil (heure de dernière activité).
- Connexion ouverte **uniquement pendant le passage**, puis socket fermée **sans déconnexion du compte**
  → la « dernière activité » affichée par WhatsApp = heure du dernier passage.
- Fichiers de session **chiffrés au repos** avec une clé issue du coffre matériel Android.
- Un appareil lié inutilisé ~30 jours est retiré par WhatsApp : un passage tous les 3 jours suffit à le garder.

## Journal

- Chaque passage est noté : début, fin, résultat, nombre de photos mises à jour (chiffré comme la session).
  Fichier `history.enc` du dossier de données (500 derniers passages), lu par `npm run history`.
  Un passage programmé écrit aussi sa sortie (sans numéros) dans `run.log` et finit par une notification.
- But : comparer avec la « dernière activité » de WhatsApp. Une activité WhatsApp plus récente que le
  dernier passage du journal = session utilisée par quelqu'un d'autre → révoquer.
- Pas de contrôle automatique du nombre d'appareils liés (jugé inutile).

## Interface

- Commande `photos` dans Termux → menu natif (`termux-dialog`) :
  Lancer maintenant · Voir le journal · Dernier passage · Réappairer WhatsApp.
- Notification de fin de passage (`termux-notification`) avec l'heure, le nombre de photos,
  et des boutons « Voir le journal » / « Relancer ».

## Sécurité Apps Script

- Web app « exécuter en tant que moi », accès « tout le monde » (appel non authentifié par Google),
  protégée par **signature des requêtes**.
- Clé de signature générée dans **Android Keystore** via `termux-keystore` : non exportable.
  Apps Script ne connaît que la **clé publique** (propriétés du script, hors code).
- Chaque requête : `{msg, sig}`, où `msg` est la chaîne JSON `{v: 1, ts, nonce, action, params}` et `sig` sa
  signature ECDSA P-256 / SHA-256 (DER, base64). La signature est vérifiée **avant** de lire `msg`.
  Rejet si signature invalide, horodatage hors fenêtre (±5 min) ou nonce déjà vu (CacheService, 15 min).
  Un appelant non authentifié reçoit seulement `unauthorized` ; la raison est dans le journal Apps Script.
- Un seul appel à la fois (`LockService`).
- Côté Termux : URL dans `config.json` du dossier de données (hors dépôt) ; délai d'attente de 3 min par appel
  (Apps Script peut réessayer jusqu'à ~75 s sur une erreur de quota).
- API minimale :
  - `ping` → `{pong: true, time}` (vérification).
  - `list` → `resourceName`, numéros (dans l'ordre de la fiche), état de la photo (aucune / profil Google / CONTACT + URL),
    marqueur `clientData` du script. Pas de noms ni autres champs.
  - `setPhoto(resourceName, jpegBase64, waPhotoId, sourceNumber)` → `updateContactPhoto`, puis écriture du marqueur
    (`updateContact`, `updatePersonFields=clientData`) ; renvoie l'URL de la nouvelle photo.
  - `setPhotos(items)` → jusqu'à 10 `setPhoto` en une requête ; un résultat par fiche (`ok`, `url` ou `error`),
    une fiche en échec n'arrête pas les autres. C'est ce qu'utilise le passage.
  - Le retour arrière n'est **pas** exposé (éditeur uniquement).
- Historique d'exécution Apps Script = trace des appels.
- Copie de secours de ce qui doit l'être (URL de la web app, etc.) dans Bitwarden.

## Risque pour le compte WhatsApp

Baileys est un client non officiel : son usage est contraire aux conditions de WhatsApp, un bannissement est possible.
Risque **accepté** vu le volume (un passage tous les 3 jours, lecture seule, requêtes espacées, aucun message envoyé).
Alternatives étudiées et écartées : API officielle (pas d'accès aux photos des autres), whatsapp-web.js (même risque,
plus lourd), applis tierces (service tiers), automatisation de l'écran (fragile), cache local de WhatsApp
(nécessite le root, téléphone non rooté).

## Modèle de menace (résumé)

| Élément | Gravité si volé | Protection |
|---|---|---|
| Session WhatsApp | Haute (lire/envoyer des messages) | Sandbox Termux, chiffrement par clé matérielle, visible et révocable dans WhatsApp, journal vs dernière activité |
| Clé de signature | Moyenne (lire les numéros, changer des photos) | Non exportable (Keystore) |
| URL Apps Script | Faible | Inutile sans signature valide |
| Compte Google | — | Protection habituelle du compte |

Un attaquant capable de voler la session depuis le téléphone a déjà des problèmes bien plus graves à offrir que WhatsApp.

## Points à valider pendant l'implémentation

- [x] Baileys 7.0.2 : appairage et requêtes validés sur le téléphone le 2026-12-04 (`npm run pair`, `npm run probe`).
      `onWhatsApp` renvoie des JID `<numéro>@s.whatsapp.net`. La réponse photo contient `id` (numérique, stable entre
      deux requêtes), `hash` (base64), `direct_path` ; image `type: image` en 640×641 px, JPEG de 30 à 60 Ko.
      Cas « pas de photo / photo masquée » (erreurs 404 / 401) couvert par les tests mais pas encore observé en vrai.
      Détails :
      - `requestPairingCode(numéro)` à la réception du premier `qr` ; l'appairage se termine par une fermeture
        « restart required » (515) puis une reconnexion. `creds.registered` n'est jamais mis à jour par Baileys :
        une session appairée se reconnaît à `creds.account`.
      - `profilePictureUrl(jid, 'image')` ne renvoie que l'URL ; l'identifiant est lu dans la réponse brute
        (`<picture id=… url=…>`) captée sur l'événement `CB:iq,,picture` pendant la requête de Baileys
        (qui ajoute lui-même le jeton de confidentialité `tctoken`). Erreurs 404 = pas de photo, 401 = masquée.
      - `onWhatsApp(...numéros E.164)` pour la correspondance des numéros.
      - Nom affiché dans la demande d'appairage : `${browser[1]} (${browser[0]})`. Avec un nom personnalisé
        (« Termux Contact Photos »), WhatsApp a refusé le code (« Couldn't link device ») le 2026-12-04 ; essai avec le
        préréglage standard de Baileys (`Browsers.ubuntu('Chrome')`) : appairage réussi le 2026-12-04, appareil affiché
        « Google Chrome (Ubuntu) » dans Appareils connectés.
- [x] `termux-keystore` : EC (256/384/521) et RSA (2048/3072/4096), clés dans le matériel sécurisé, sans authentification
      utilisateur. `sign` lit stdin et écrit la signature brute (ECDSA : DER). Clés `wcp-sign` (EC P-256) et `wcp-session`
      (RSA 2048) créées le 2026-12-04 ; signatures vérifiées hors du téléphone avec la seule clé publique (x, y).
- [x] Vérification ECDSA P-256 côté Apps Script : pas de vérification native, ni de bibliothèque tierce → `P256.gs`,
      implémentation BigInt d'une centaine de lignes (vérification seule). Testée contre la crypto de Node et sur les
      vraies signatures du téléphone. Web app déployée le 2026-12-04 ; une requête signée par une autre clé est refusée.
      Bout en bout depuis le téléphone le 2026-12-04 : `ping` et `list` signés par `wcp-sign` acceptés (~3 s par appel),
      125 fiches, états none 121 / mine 3 / script 1 (le contact de test), cohérents avec `diagnose`.
- [x] Chiffrement de la session : `termux-keystore` ne fait que signer. Signature RSA PKCS#1 v1.5 d'un défi fixe → HKDF → clé AES-256-GCM.
      Déterminisme de la signature `SHA256withRSA` vérifié le 2026-12-04 (deux signatures identiques). Implémenté (`termux/src/crypto.js`, `auth-state.js`) et utilisé par l'appairage.
- [ ] Stabilité de l'URL de photo Google entre deux lectures (sert à reconnaître les photos posées par le script).
      Stable sur quelques minutes le 2026-12-04. Contact de test supprimé le 2026-12-04 (le retour arrière aurait retiré
      sa photo) : la vérification se fait sur les vraies photos — une fiche « script » doit le rester d'un passage à
      l'autre sur plusieurs jours (`unchanged` stable, aucune fiche qui bascule en `mine`).
- [x] Sources de photo renvoyées par `people.connections.list` (`personFields=photos,clientData`) sur des contacts réels :
      `CONTACT:default` (initiale), `CONTACT` (assignée), `PROFILE` / `PROFILE:default` en plus. Validé le 2026-12-04 sur 124 contacts.
- [x] Nom d'appareil réellement affiché par WhatsApp : « Google Chrome (Ubuntu) » (nom personnalisé refusé à l'appairage).
- [ ] Quotas People API en écriture depuis Apps Script (une suppression du retour arrière = 2 écritures : photo + marqueur).
      Mesures du 2026-12-04, aucune erreur de quota : premier passage complet, 61 photos (~120 écritures) en 6 min 54,
      soit ~6,8 s par photo (relecture + photo + marqueur côté Apps Script) ; retour arrière de 66 photos (~130 écritures) en deux
      exécutions (52 en 4 min, limite de temps atteinte, puis 14), ~4,7 s par fiche. À suivre pendant le reste du plan de test.
- [x] `clientData` lisible et modifiable via le service People avancé d'Apps Script, invisible dans Google Contacts web
      (fiche et formulaire de modification) et dans l'appli Contacts Android. Validé le 2026-12-04.

## Structure prévue du dépôt

```
termux/        projet Node (Baileys, signature, chiffrement, menu, planification)
apps-script/   Code.gs (People API), WebApp.gs + P256.gs (web app signée), Diagnostics.gs (validation),
               appsscript.json (service People, réglages de la web app), test/ (tests Node)
docs/          conception, installation
```

Jamais dans le dépôt : session WhatsApp, journal, état local, URL de la web app, clés.
