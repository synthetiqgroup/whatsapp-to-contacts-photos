# Installation — whatsapp-to-contacts-photos

## 1. Apps Script (compte Google)

### Créer le projet

1. Ouvrir <https://script.google.com> avec le compte Google qui porte les contacts → **Nouveau projet**.
   Le renommer `whatsapp-to-contacts-photos`.
2. **Paramètres du projet** (roue dentée) → cocher **Afficher le fichier manifeste « appsscript.json »**.
3. Dans l'éditeur, recréer les fichiers de `apps-script/` en copiant leur contenu :
   - `appsscript.json` (remplace le contenu existant) ;
   - `Code.gs` (remplace le `Code.gs` par défaut) ;
   - `Diagnostics.gs` (bouton **+** → Script, nommé `Diagnostics`).
4. Enregistrer. Le service avancé **People API** est activé par le manifeste
   (il apparaît sous **Services** dans la colonne de gauche).

> Alternative en ligne de commande : [clasp](https://github.com/google/clasp) (`clasp create`, puis `clasp push`
> depuis `apps-script/`). `.clasprc.json` (identifiants) ne doit jamais être versionné.

### Valider (fonctions de `Diagnostics.gs`)

Choisir la fonction dans la liste en haut de l'éditeur, puis **Exécuter**. Le résultat s'affiche dans le
**Journal d'exécution**. Au premier lancement, Google demande l'autorisation d'accéder aux contacts.

| Ordre | Fonction | Ce qu'on vérifie |
|---|---|---|
| 1 | `diagnostic` | Lecture seule. Répartition des photos (aucune / initiale / profil Google / assignée) et numéros ignorés. |
| 2 | `testCreerContact` | Crée le contact « ZZ test whatsapp-to-contacts-photos ». |
| 3 | `testPoserPhoto` | Pose l'image de test et le marqueur ; relit l'état (doit valoir `script`). |
| — | *(à la main)* | Ouvrir le contact de test dans l'appli Contacts (web et Android) : la photo est là, le marqueur n'apparaît nulle part. |
| 4 | `testRelire` | Quelques minutes plus tard : URL stable, état toujours `script`. |
| — | *(optionnel)* | Remplacer la photo à la main dans Contacts, puis `testRelire` → état `mine`. |
| 5 | `testRetourArriere` | Photo supprimée si elle vient du script, marqueur effacé. |
| 6 | `testSupprimerContact` | Supprime le contact de test. |

### Retour arrière

Fonction `removeScriptPhotos` dans `Code.gs`, à lancer depuis l'éditeur. Elle supprime uniquement les photos
posées par le script et efface les marqueurs. Si le journal indique « restant » supérieur à 0, la relancer.

## 2. Termux (téléphone)

À venir.
