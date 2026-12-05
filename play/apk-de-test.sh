#!/usr/bin/env bash
# Fabrique, à partir de l'AAB qui part sur Google Play, l'APK installable du test d'ouverture (test-appli.sh) :
#   bash apk-de-test.sh <app-release.aab> <sortie.apk>
# - APK universel construit par bundletool (même contenu que ce que Google Play installera) ;
# - copie de test seulement : l'inspection de la WebView est activée et les messages de la console JS passent dans
#   logcat (assets/capacitor.config.json), pour que test-webview.mjs puisse lire les erreurs ;
# - signée avec une clé jetable créée ici : la clé d'importation du jeu n'est jamais utilisée pour ce test.
# Variables : BUNDLETOOL (commande, défaut « java -jar $BUNDLETOOL_JAR »), ANDROID_HOME (build-tools), PYTHON.
set -euo pipefail
aab=$1; sortie=$2
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
BT=${BUNDLETOOL:-java -jar ${BUNDLETOOL_JAR:?BUNDLETOOL_JAR ou BUNDLETOOL manquant}}
PY=${PYTHON:-python3}
bt=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -n 1)

keytool -genkeypair -keystore "$tmp/test.jks" -storetype PKCS12 -storepass test-appli -keypass test-appli \
  -alias test -keyalg RSA -keysize 2048 -validity 2 -dname 'CN=Test ouverture' >/dev/null 2>&1

$BT build-apks --mode=universal --bundle="$aab" --output="$tmp/u.apks" \
  --ks="$tmp/test.jks" --ks-pass=pass:test-appli --ks-key-alias=test --key-pass=pass:test-appli >/dev/null
unzip -q -o "$tmp/u.apks" universal.apk -d "$tmp"

# capacitor.config.json : inspection WebView + console vers logcat (les autres entrées sont recopiées telles quelles)
"$PY" - "$tmp/universal.apk" "$tmp/modifie.apk" <<'PY'
import json, sys, zipfile
src, dst = sys.argv[1:3]
zi = zipfile.ZipFile(src); zo = zipfile.ZipFile(dst, 'w')
vu = False
for it in zi.infolist():
    if it.filename.startswith('META-INF/'): continue
    data = zi.read(it.filename)
    if it.filename == 'assets/capacitor.config.json':
        c = json.loads(data); c.setdefault('android', {})['webContentsDebuggingEnabled'] = True
        c['loggingBehavior'] = 'production'; c['android']['loggingBehavior'] = 'production'
        data = json.dumps(c).encode(); vu = True
    n = zipfile.ZipInfo(it.filename, it.date_time); n.compress_type = it.compress_type; n.external_attr = it.external_attr
    zo.writestr(n, data)
zo.close()
if not vu: sys.exit('assets/capacitor.config.json absent : est-ce bien un jeu Capacitor ?')
PY

"$bt/zipalign" -f -p 4 "$tmp/modifie.apk" "$tmp/aligne.apk"
"$bt/apksigner" sign --ks "$tmp/test.jks" --ks-pass pass:test-appli --key-pass pass:test-appli --ks-key-alias test \
  --out "$sortie" "$tmp/aligne.apk"
echo "APK de test : $sortie ($(du -h "$sortie" | cut -f1))"
