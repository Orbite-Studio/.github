# Publication Android sur Google Play (commun aux jeux)

- `../.github/workflows/android-play.yml` : workflow réutilisable (`workflow_call`). Il vérifie la version, lance les
  tests, construit l'AAB signé et l'envoie par l'API Google Play Developer v3. Les jeux l'appellent depuis leur
  `.github/workflows/android-release.yml` sur un tag `android-v<version>` (production, envoyé à l'examen) ou
  `android-v<version>-interne` (test interne).
- `televerser-aab.mjs` : script d'envoi sans dépendance (Node 18+). L'envoi à l'examen (`--envoyer`) n'est accepté
  que dans GitHub Actions.
- **Test d'ouverture**, avant tout envoi (étape 4 du workflow ; entrée `test-appli: false` pour le sauter en urgence) :
  - `apk-de-test.sh` : APK universel tiré de l'AAB (bundletool), inspection WebView activée, clé jetable ;
  - `test-appli.sh` : sur émulateur Android 15 (ou téléphone relié par adb), installation neuve, ouverture, 400
    touchers au hasard (monkey). Échec si l'appli plante, ne répond pas, quitte le premier plan à l'ouverture, a une
    erreur JS non rattrapée ou affiche « … n'a pas pu démarrer » ;
  - `test-webview.mjs` : lit la WebView par DevTools (erreurs JS, texte affiché) et lance `window.__smoke()` si le jeu
    en a un : parcours propre au jeu (ouvrir une partie, jouer deux coups), promesse qui renvoie `"ok"` ou
    `{ ok, detail }`. À n'exposer que dans le build Android, sans effet sur la sauvegarde du joueur.
  Captures et journaux : artefact `test-appli-<version>-<code>` du run. En local (Windows, Git Bash) : mêmes scripts,
  avec `adb`, `java`, `python` et `ANDROID_HOME` dans l'environnement.

Aucun secret ici : chaque dépôt de jeu a les siens (`ANDROID_KEYSTORE_B64`, `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_PASSWORD`, `PLAY_SERVICE_ACCOUNT_JSON`).
