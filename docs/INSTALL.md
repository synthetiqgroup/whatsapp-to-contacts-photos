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

> En ligne de commande avec [clasp](https://github.com/google/clasp) (utilisé pour ce projet) :
> activer « Google Apps Script API » sur <https://script.google.com/home/usersettings>, puis depuis la racine du dépôt
> `clasp login`, `clasp create --type standalone --title whatsapp-to-contacts-photos --rootDir apps-script`
> (remettre ensuite `apps-script/appsscript.json` avec `git checkout`, clasp le remplace), puis `clasp push`.
> `.clasp.json` et `~/.clasprc.json` ne sont pas versionnés.

### Tests locaux

`node --test apps-script/test/` : teste `Code.gs` contre un faux service People (aucun accès au compte).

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

### Retour arrière

Fonction `removeScriptPhotos` dans `Code.gs`, à lancer depuis l'éditeur. Elle supprime uniquement les photos
posées par le script et efface les marqueurs. Si le journal indique « remaining » ou « failed » supérieur à 0, la relancer.

## 2. Termux (téléphone)

À venir.
