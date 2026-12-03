# Publication Android sur Google Play (commun aux jeux)

- `../.github/workflows/android-play.yml` : workflow réutilisable (`workflow_call`). Il vérifie la version, lance les
  tests, construit l'AAB signé et l'envoie par l'API Google Play Developer v3. Les jeux l'appellent depuis leur
  `.github/workflows/android-release.yml` sur un tag `android-v<version>` (production, envoyé à l'examen) ou
  `android-v<version>-interne` (test interne).
- `televerser-aab.mjs` : script d'envoi sans dépendance (Node 18+). L'envoi à l'examen (`--envoyer`) n'est accepté
  que dans GitHub Actions.

Aucun secret ici : chaque dépôt de jeu a les siens (`ANDROID_KEYSTORE_B64`, `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_PASSWORD`, `PLAY_SERVICE_ACCOUNT_JSON`).
