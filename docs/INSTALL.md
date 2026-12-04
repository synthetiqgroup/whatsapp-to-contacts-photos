# Installation — whatsapp-to-contacts-photos

## 1. Apps Script (compte Google)

### Créer le projet

1. Ouvrir <https://script.google.com> avec le compte Google qui porte les contacts → **Nouveau projet**.
   Le renommer `whatsapp-to-contacts-photos`.
2. **Paramètres du projet** (roue dentée) → cocher **Afficher le fichier manifeste « appsscript.json »**.
3. Dans l'éditeur, recréer les fichiers de `apps-script/` en copiant leur contenu :
   - `appsscript.json` (remplace le contenu existant) ;
   - `Code.gs` (remplace le `Code.gs` par défaut) ;
   - `Diagnostics.gs`, `P256.gs`, `WebApp.gs` (bouton **+** → Script, nommés `Diagnostics`, `P256`, `WebApp`).
4. Enregistrer. Le service avancé **People API** est activé par le manifeste
   (il apparaît sous **Services** dans la colonne de gauche).

> En ligne de commande avec [clasp](https://github.com/google/clasp) (utilisé pour ce projet) :
> activer « Google Apps Script API » sur <https://script.google.com/home/usersettings>, puis depuis la racine du dépôt
> `clasp login`, `clasp create --type standalone --title whatsapp-to-contacts-photos --rootDir apps-script`
> (remettre ensuite `apps-script/appsscript.json` avec `git checkout`, clasp le remplace), puis `clasp push`.
> `.clasp.json` et `~/.clasprc.json` ne sont pas versionnés.

### Tests locaux

```bash
node --test 'apps-script/test/*.test.mjs'
```

Teste `Code.gs` contre un faux service People, la vérification ECDSA de `P256.gs` contre la crypto de Node,
et `WebApp.gs` avec des requêtes construites par le client Termux (`termux/src/google.js`). Aucun accès au compte.
Attendu : `ℹ fail 0`.

### Valider (fonctions de `Diagnostics.gs`)

Choisir la fonction dans la liste en haut de l'éditeur, puis **Exécuter**. Le résultat s'affiche dans le
**Journal d'exécution**. Au premier lancement, Google demande l'autorisation d'accéder aux contacts.

| Ordre | Fonction | Ce qu'on vérifie |
|---|---|---|
| 1 | `diagnose` | Lecture seule. Répartition des photos (aucune / initiale / profil Google / assignée) et numéros ignorés. |
| 2 | `testCreateContact` | Crée le contact « ZZ test whatsapp-to-contacts-photos ». |
| 3 | `testSetPhoto` | Pose l'image de test et le marqueur ; relit l'état (doit valoir `script`). |
| — | *(à la main)* | Ouvrir le contact de test dans l'appli Contacts (web et Android) : la photo est là, le marqueur n'apparaît nulle part. |
| 4 | `testReread` | Quelques minutes plus tard : URL stable, état toujours `script`. |
| — | *(optionnel)* | Remplacer la photo à la main dans Contacts, puis `testReread` → état `mine`. |
| 5 | `testRollback` | Photo supprimée si elle vient du script, marqueur effacé. |
| 6 | `testDeleteContact` | Supprime le contact de test. |

### Web app (appelée par le téléphone)

Déployée « exécuter en tant que moi », accès « tout le monde » (réglages fixés par `appsscript.json`).
Google n'authentifie pas l'appelant : chaque requête doit être signée par la clé `wcp-sign` du téléphone,
sinon la réponse est `{"ok":false,"error":"unauthorized"}`.

**Déploiement** — avec clasp, depuis la racine du dépôt :

```bash
clasp push --force
```

```bash
clasp create-version "description"
```

Premier déploiement (remplacer `N` par le numéro de version affiché) :

```bash
clasp create-deployment -V N -d "description"
```

Mises à jour suivantes : même URL, en réutilisant l'identifiant du déploiement (`clasp list-deployments`,
la ligne **qui n'est pas** `@HEAD`) :

```bash
clasp update-deployment ID_DU_DEPLOIEMENT -V N -d "description"
```

Sans clasp : **Déployer** → **Nouveau déploiement** → type **Application Web**, **Exécuter en tant que : Moi**,
**Qui a accès : Tout le monde** ; pour une mise à jour, **Déployer** → **Gérer les déploiements** → crayon →
**Version : Nouvelle version**.

URL de la web app : `https://script.google.com/macros/s/ID_DU_DEPLOIEMENT/exec`. Elle ne va **jamais** dans le
dépôt : on la saisit sur le téléphone (§ 2.6) et on en garde une copie dans Bitwarden.

> Le parseur d'Apps Script refuse les littéraux BigInt (`1n`) : `P256.gs` utilise `BigInt(1)`.

**Clé publique** — **Paramètres du projet** → **Propriétés du script** → **Modifier les propriétés de script** →
**Ajouter une propriété de script** :

- Propriété : `SIGNING_PUBLIC_KEY`
- Valeur : la ligne affichée par `npm run public-key` sur le téléphone (§ 2.6), de la forme
  `{"x":"…64 caractères hex…","y":"…64 caractères hex…"}`

puis **Enregistrer les propriétés de script**. Pas besoin de redéployer. Si la clé `wcp-sign` est recréée,
remplacer cette valeur.

Contrôle rapide depuis n'importe quel ordinateur (doit répondre `unauthorized`, la requête n'étant pas signée) :

```bash
curl -sL https://script.google.com/macros/s/ID_DU_DEPLOIEMENT/exec
```

### Retour arrière

Fonction `removeScriptPhotos` dans `Code.gs`, à lancer depuis l'éditeur. Elle supprime uniquement les photos
posées par le script et efface les marqueurs. Si le journal indique « remaining » ou « failed » supérieur à 0, la relancer.
Elle prend le même verrou que la web app : si un passage du téléphone est en cours, elle attend jusqu'à 1 min, puis
s'arrête sans rien faire (« A phone run is using the web app ») ; la relancer après le passage.

## 2. Termux (téléphone)

Toutes les commandes se tapent dans Termux, une par une, dans l'ordre. Le résultat attendu est indiqué sous chacune.

### 2.1 Applis (F-Droid uniquement)

Termux et Termux:API doivent venir **de la même source** (même signature) : F-Droid, dépôt principal.
Ne pas mélanger avec le Play Store, GitHub ou IzzyOnDroid.

1. Vérifier la source de Termux :

   ```bash
   termux-info | grep TERMUX_APK_RELEASE
   ```

   Attendu : `TERMUX_APK_RELEASE=F_DROID`. Sinon : désinstaller Termux et le réinstaller depuis F-Droid
   (<https://f-droid.org/packages/com.termux/>).

2. Installer **Termux:API** depuis F-Droid : <https://f-droid.org/packages/com.termux.api/>.

3. Réglages Android → Applis → **Termux** et **Termux:API** → Batterie → **Sans restriction**, et autoriser
   l'**activité en arrière-plan** si le téléphone propose ce réglage à part (sinon Android peut endormir Termux
   pendant l'appairage ou couper le passage planifié). Autoriser les **notifications** pour Termux:API.

### 2.2 Paquets

```bash
pkg update && pkg upgrade -y
```

Si une question porte sur un fichier de configuration (`*** ... (Y/I/N/O/D/Z) [default=N] ?`), répondre `N`.

```bash
pkg install -y nodejs-lts git openssh termux-api
```

Vérifications :

```bash
node --version
```

Attendu : `v` suivi de la version LTS (noter le numéro majeur : le Mac de développement doit utiliser le même).

```bash
termux-battery-status
```

Attendu : un JSON (`{"health": ..., "percentage": ...}`). Si la commande reste bloquée, Termux:API n'est pas
installé depuis la même source que Termux, ou l'appli Termux:API n'a jamais été ouverte.

```bash
termux-keystore list
```

Attendu : `[]` (aucune clé pour l'instant) ou la liste des clés existantes.

### 2.3 Accès au dépôt (clé de déploiement en lecture seule)

Le dépôt est privé. Le téléphone y accède avec une **clé de déploiement** : une clé SSH qui ne donne accès
qu'à ce dépôt, en lecture seule. Aucun compte GitHub n'est connecté sur le téléphone.

```bash
ssh-keygen -t ed25519 -C "termux-whatsapp-to-contacts-photos" -f ~/.ssh/id_ed25519 -N ""
```

```bash
cat ~/.ssh/id_ed25519.pub
```

Attendu : une ligne `ssh-ed25519 AAAA... termux-whatsapp-to-contacts-photos`. C'est la clé **publique**
(sans danger à copier). L'ajouter au dépôt, depuis un ordinateur connecté à GitHub :

```bash
gh repo deploy-key add cle.pub --repo michael-rx/whatsapp-to-contacts-photos --title "Termux phone"
```

(`cle.pub` = un fichier contenant la ligne copiée ; sans `--allow-write`, la clé est en lecture seule.)

Puis, sur le téléphone :

```bash
git clone git@github.com:michael-rx/whatsapp-to-contacts-photos.git ~/whatsapp-to-contacts-photos
```

À la première connexion, SSH demande de confirmer l'empreinte de GitHub. Vérifier qu'elle vaut
`SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU` (empreinte ED25519 publiée par GitHub), puis taper `yes`.

Mettre à jour plus tard :

```bash
git -C ~/whatsapp-to-contacts-photos pull
```

### 2.4 Clés du coffre Android (`termux-keystore`)

Deux clés, créées une seule fois, **non exportables** (elles ne quittent jamais le coffre matériel) :

| Alias | Type | Rôle |
|---|---|---|
| `wcp-sign` | EC P-256 | Signer les requêtes envoyées à la web app Apps Script |
| `wcp-session` | RSA 2048 | Dériver la clé de chiffrement de la session WhatsApp (signature RSA déterministe) |

L'option `-u` est volontairement omise : avec elle, la clé ne serait utilisable qu'après un déverrouillage
récent du téléphone, ce qui bloquerait les passages planifiés.

```bash
termux-keystore generate wcp-sign -a EC -s 256
```

```bash
termux-keystore generate wcp-session -a RSA -s 2048
```

```bash
termux-keystore list -d
```

Attendu : les deux alias, avec leurs paramètres **publics** (sans danger à copier).

> Les clés sont liées à l'appli Termux : désinstaller Termux ou effacer ses données les détruit.
> Il faudra alors en recréer, mettre à jour la clé publique côté Apps Script et réappairer WhatsApp.

#### Vérifications

Signature EC (deux exécutions → deux signatures **différentes**, normal pour ECDSA) :

```bash
printf 'test' | termux-keystore sign wcp-sign SHA256withECDSA | base64 -w0; echo
```

Signature vérifiable :

```bash
printf 'test' > $PREFIX/tmp/msg && termux-keystore sign wcp-sign SHA256withECDSA < $PREFIX/tmp/msg > $PREFIX/tmp/sig && termux-keystore verify wcp-sign SHA256withECDSA $PREFIX/tmp/sig < $PREFIX/tmp/msg
```

Signature RSA déterministe (deux exécutions → la **même** empreinte ; message de test jetable,
différent du défi réel utilisé pour dériver la clé) :

```bash
printf 'determinism check' | termux-keystore sign wcp-session SHA256withRSA | sha256sum
```

### 2.5 Projet Node et appairage WhatsApp

Dépendances (versions figées par `termux/package-lock.json` ; `termux/.npmrc` évite d'installer les
dépendances optionnelles de Baileys, comme `sharp`, qui ne compilent pas sur Android) :

```bash
cd ~/whatsapp-to-contacts-photos/termux && npm ci
```

Les avertissements `install-scripts` sont attendus (npm bloque les scripts d'installation, aucun n'est nécessaire).

Tests locaux (aucun accès à WhatsApp ni au coffre) :

```bash
npm test
```

Attendu : `ℹ fail 0`.

#### Appairage (une seule fois)

Remplacer le numéro par **son propre numéro WhatsApp**, au format international, sans le 0 initial :

```bash
npm run pair -- +33612345678
```

Pour voir le détail des échanges en cas d'échec : `WCP_LOG_LEVEL=info npm run pair -- +33612345678`.

1. Le script dérive la clé de chiffrement depuis le coffre (`wcp-session`) et vérifie qu'elle est stable.
2. Il affiche un **code d'appairage** à 8 caractères (aussi envoyé en notification).
3. Dans WhatsApp : **Appareils connectés** → **Connecter un appareil** → **Connecter avec un numéro de
   téléphone à la place** → saisir le code.
4. Le script affiche `Paired as …`, attend 20 s la synchronisation initiale, enregistre la session chiffrée
   et se déconnecte (sans délier l'appareil).

L'appareil apparaît dans **Appareils connectés** sous le nom **« Google Chrome (Ubuntu) »**.

La session est stockée chiffrée dans `~/.local/share/whatsapp-to-contacts-photos/session.enc`
(hors du dépôt, lisible par Termux uniquement).

#### Vérification des photos (lecture seule)

Avec un ou plusieurs numéros de contacts qui ont une photo WhatsApp :

```bash
npm run probe -- +33611111111 +33622222222
```

Pour chaque numéro : présence sur WhatsApp, identifiant de photo et chemin de l'URL (deux fois, pour vérifier
qu'ils sont stables), taille de l'image téléchargée. Ne modifie rien.

#### Réappairer

Dans WhatsApp, délier l'appareil (**Appareils connectés** → l'appareil → **Déconnecter**), puis :

```bash
rm ~/.local/share/whatsapp-to-contacts-photos/session.enc
```

et relancer `npm run pair`.

### 2.6 Web app Apps Script

Clé publique à copier dans la propriété `SIGNING_PUBLIC_KEY` du script (§ 1, « Web app ») :

```bash
cd ~/whatsapp-to-contacts-photos/termux && npm run public-key
```

Enregistrer l'URL de la web app (stockée dans `~/.local/share/whatsapp-to-contacts-photos/config.json`,
hors du dépôt) :

```bash
npm run set-url -- https://script.google.com/macros/s/ID_DU_DEPLOIEMENT/exec
```

Vérification (lecture seule : un `ping` signé, puis la liste des contacts résumée en nombres) :

```bash
npm run google-check
```

Attendu : `ping: {"pong":true,…}` puis `list: N contacts, … photo states {…}`.
`Web app refused ping: unauthorized` signifie que la clé publique du script ne correspond pas à `wcp-sign`
(ou que l'horloge du téléphone a plus de 5 minutes d'écart) ; le détail est dans **Exécutions** de l'éditeur Apps Script.

### 2.7 Passage complet

Un passage : liste des contacts (web app), recherche des photos WhatsApp (seulement pour les fiches sans photo à moi,
une requête par numéro, 0,5 s entre deux requêtes), fermeture de WhatsApp, puis envoi des photos à poser ou à
mettre à jour, par paquets de 5 (2 s entre deux paquets). N'affiche jamais de numéro : seulement des nombres et des identifiants de fiche
(`people/c…`). Chaque passage est noté dans le journal chiffré (`history.enc` dans le dossier de données).

Simulation (n'écrit rien dans Contacts) :

```bash
npm run sync -- --dry-run
```

Passage limité (au plus N photos posées), puis passage complet :

```bash
npm run sync -- --limit 5
```

```bash
npm run sync
```

Un passage relancé sans changement ne doit rien écrire (`set: 0`, `updated: 0`). Si une fiche échoue, les autres
continuent ; après 3 échecs de suite, le passage s'arrête (le suivant reprendra). Code de sortie : 0 = OK,
3 = terminé avec des échecs, 1 = arrêté.

Journal des passages :

```bash
npm run history
```

### 2.8 Planification

Passage périodique par `termux-job-scheduler` (survit au redémarrage, seulement avec du réseau). Android impose
**15 min minimum**. Remplacer l'intervalle reprogramme la même tâche.

```bash
npm run schedule -- 3d
```

Autres formes : `15m`, `12h` ; `npm run schedule -- status` (tâche programmée) ; `npm run schedule -- off` (arrêt).

Un passage programmé écrit sa sortie dans `~/.local/share/whatsapp-to-contacts-photos/run.log` et se termine par une
notification « Contact photos » (résumé du passage). Pour suivre :

```bash
tail -n 30 ~/.local/share/whatsapp-to-contacts-photos/run.log
```
