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
| Paquets Termux | `pkg install nodejs-lts git termux-api` | — |
| Baileys | npm `baileys` | 7.0.1 |

Ne pas mélanger les sources (Play Store, GitHub, IzzyOnDroid) : même `sharedUserId`.
Hors périmètre : Termux:Widget, Tasker, Termux:GUI (pas sur F-Droid), Termux Vault.

## Règles métier

1. Contacts concernés : présents dans Google Contacts **et** sur WhatsApp
   (correspondance par numéro normalisé E.164, région par défaut FR).
2. Contact avec une photo **assignée par moi** (photo de source CONTACT non posée par le script) → on n'y touche jamais.
3. Le script reconnaît ses propres photos (URL de la photo Google mémorisée après mise à jour).
4. Détection des changements : identifiant de photo renvoyé par la requête de photo de profil WhatsApp
   (Baileys le jette ; faire la requête brute pour le récupérer). Téléchargement et envoi seulement si l'identifiant a changé.
5. Contact qui supprime sa photo WhatsApp → **on garde la dernière**.
6. Photo posée par le script puis supprimée par moi dans Contacts → **le script la remet**.
7. Résolution : photo WhatsApp complète (~640 px), pas la miniature.
8. Seul le champ photo est modifié (jamais la fiche entière : anniversaires, notes, etc. intacts).

## Planification

- `termux-job-scheduler` lance une vérification **quotidienne** (persistée au redémarrage).
- Le script ne travaille que si le dernier passage réussi date de **7 jours ou plus** (rattrape un jour manqué).
- Petite pause entre les requêtes WhatsApp et entre les écritures Google.

## Session WhatsApp

- **Permanente**, liée une fois par **code d'appairage** (pas de QR).
- **Nom d'appareil précis**, reconnaissable dans « Appareils connectés » (vérifier l'affichage réel au premier appairage).
- Connexion ouverte **uniquement pendant le passage**, puis socket fermée **sans déconnexion du compte**
  → la « dernière activité » affichée par WhatsApp = heure du dernier passage.
- Fichiers de session **chiffrés au repos** avec une clé issue du coffre matériel Android.
- Un appareil lié inutilisé ~30 jours est retiré par WhatsApp : le rythme hebdomadaire suffit à le garder.

## Journal

- Chaque passage est noté : début, fin, résultat, nombre de photos mises à jour (chiffré comme la session).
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
- Chaque requête : horodatage + nonce + corps, signés. Rejet si signature invalide,
  horodatage hors fenêtre (~5 min) ou nonce déjà vu (CacheService).
- API minimale :
  - `list` → `resourceName`, numéros, état de la photo (par défaut / CONTACT + URL). Pas de noms ni autres champs.
  - `setPhoto(resourceName, jpegBase64)` → `updateContactPhoto`, renvoie l'URL de la nouvelle photo.
- Historique d'exécution Apps Script = trace des appels.
- Copie de secours de ce qui doit l'être (URL de la web app, etc.) dans Bitwarden.

## Modèle de menace (résumé)

| Élément | Gravité si volé | Protection |
|---|---|---|
| Session WhatsApp | Haute (lire/envoyer des messages) | Sandbox Termux, chiffrement par clé matérielle, visible et révocable dans WhatsApp, journal vs dernière activité |
| Clé de signature | Moyenne (lire les numéros, changer des photos) | Non exportable (Keystore) |
| URL Apps Script | Faible | Inutile sans signature valide |
| Compte Google | — | Protection habituelle du compte |

Un attaquant capable de voler la session depuis le téléphone a déjà des problèmes bien plus graves à offrir que WhatsApp.

## Points à valider pendant l'implémentation

- [ ] Baileys 7.0.1 : `requestPairingCode`, requête brute de photo de profil pour récupérer l'identifiant, `onWhatsApp` pour la correspondance des numéros.
- [ ] `termux-keystore` : algorithmes disponibles (EC / RSA) et format de signature ; vérification côté Apps Script (pas de vérification ECDSA/RSA native → bibliothèque JS embarquée, ex. jsrsasign).
- [ ] Chiffrement de la session : `termux-keystore` ne fait que signer. Piste : signature RSA PKCS#1 v1.5 (déterministe) d'un défi fixe → HKDF → clé AES-256-GCM. À valider.
- [ ] Stabilité de l'URL de photo Google entre deux lectures (sert à reconnaître les photos posées par le script).
- [ ] Nom d'appareil réellement affiché par WhatsApp.
- [ ] Quotas People API en écriture depuis Apps Script.

## Structure prévue du dépôt

```
termux/        projet Node (Baileys, signature, chiffrement, menu, planification)
apps-script/   Code.gs, appsscript.json (service People activé)
docs/          conception, installation
```

Jamais dans le dépôt : session WhatsApp, journal, état local, URL de la web app, clés.
