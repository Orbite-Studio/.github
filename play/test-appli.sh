#!/usr/bin/env bash
# Test d'ouverture d'un jeu Android sur émulateur (ou téléphone relié par adb), avant tout envoi sur Google Play :
#   bash test-appli.sh <apk de test> <paquet> <dossier des captures et journaux>
# 1. émulateur au calme (charge < 3), installation neuve, ouverture, 25 s d'attente ;
# 2. échec si l'appli a planté, ne répond pas, n'est pas au premier plan, a une erreur JS non rattrapée, affiche son
#    message d'échec de démarrage, ou si son parcours window.__smoke() échoue (test-webview.mjs) ;
# 3. touchers et glissés au hasard (monkey, graine fixe : même suite à chaque run), sans touches retour/accueil ni
#    changement d'appli ; mêmes contrôles ensuite ;
# 4. captures d'écran après l'ouverture et après les touchers.
# Pubs : un émulateur est un appareil de test pour Google Mobile Ads (pubs de test seulement) ; vérifié dans logcat.
# Achats : pas de compte Google dans l'émulateur, un achat doit échouer proprement (sinon : plantage → échec).
# ANR du jeu sous surcharge de l'émulateur (charge ≥ SEUIL_CHARGE au moment de l'ANR, ou Android lui-même ne répond
# plus) : avertissement, pas échec. Sur le runner à 2 processeurs, le rendu logiciel peut figer tout le système ;
# un plantage, une erreur JS ou un message d'échec restent bloquants.
# Variables : ADB (défaut adb), TOUCHERS (défaut 400), ATTENTE (défaut 25 s), SEUIL_CHARGE (défaut 8).
set -uo pipefail
apk=$1; paquet=$2; out=$3
A=${ADB:-adb}; TOUCHERS=${TOUCHERS:-400}; ATTENTE=${ATTENTE:-25}; SEUIL_CHARGE=${SEUIL_CHARGE:-8}
ici=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$out"
resume=${GITHUB_STEP_SUMMARY:-/dev/null}
echecs=(); surcharge=()
echec() { echecs+=("$1"); echo "::error::$1"; }

capture() { "$A" exec-out screencap -p > "$out/$1.png" 2>/dev/null || true; }
plantage() {  # plantage Java/natif de l'appli depuis le dernier logcat -c
  # seulement les plantages du jeu (un plantage du système de l'émulateur n'est pas celui du jeu)
  "$A" logcat -d -b crash 2>/dev/null | grep -B 2 -A 12 -E "Process: $paquet|>>> $paquet <<<" | head -n 25
}
anr() {  # $1 : moment (« à l'ouverture »…) ; $2… : journaux (logcat enregistré, sortie de monkey)
  local moment=$1; shift
  local a; a=$(cat "$@" 2>/dev/null | grep -E "ANR in $paquet|// NOT RESPONDING: $paquet " | head -n 3)
  [ -n "$a" ] || return 0
  echo "$a"
  # charge au moment de l'ANR (ligne « Load: » qui suit l'ANR du jeu) ; ANR d'Android lui-même (system_server)
  local l; l=$(cat "$@" 2>/dev/null | awk -v p="ANR in $paquet" 'index($0, p) { f = 1 } f && /Load: / { sub(/.*Load: /, ""); print $1; exit }')
  local sys=""; cat "$@" 2>/dev/null | grep -qE "ANR in system( |$)|// NOT RESPONDING: system " && sys=" ; Android lui-même ne répond plus"
  if [ -n "$sys" ] || awk -v c="${l:-0}" -v s="$SEUIL_CHARGE" 'BEGIN { exit !(c >= s) }'; then
    echo "::warning::le jeu ne répond pas $moment, mais l'émulateur est saturé (charge ${l:-?}${sys}) : ANR non compté"
    surcharge+=("ANR $moment sous surcharge (charge ${l:-?}${sys})")
  else
    echec "l'appli ne répond pas (ANR) $moment (charge ${l:-?})"
  fi
}
pid() { "$A" shell pidof "$paquet" 2>/dev/null | tr -d '\r'; }
premier_plan() { "$A" shell dumpsys activity activities 2>/dev/null | grep -m1 -E 'topResumedActivity|mResumedActivity' | tr -d '\r'; }
webview() {  # $1 : nom du rapport ; $2… : options de test-webview.mjs
  local nom=$1; shift
  local p; p=$(pid); [ -n "$p" ] || return 1
  local sock; sock=$("$A" shell cat /proc/net/unix 2>/dev/null | grep -o "webview_devtools_remote_$p" | head -n 1)
  [ -n "$sock" ] || { echo "inspection WebView indisponible (socket absente)"; return 2; }
  "$A" forward --remove tcp:9222 >/dev/null 2>&1; "$A" forward tcp:9222 "localabstract:$sock" >/dev/null
  node "$ici/test-webview.mjs" --port 9222 --rapport "$out/$nom.json" "$@"
}

"$A" wait-for-device
until [ "$("$A" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; do sleep 2; done
"$A" shell input keyevent 82 >/dev/null 2>&1 || true   # déverrouille l'écran
"$A" shell settings put global window_animation_scale 0 >/dev/null 2>&1 || true
# écran réduit (720×1600 au lieu de 1080×2400, même taille en dp) : le rendu est logiciel (swiftshader) et coûte
# au pixel ; près de 2,3 fois moins de pixels à dessiner par image, mise en page du jeu inchangée
"$A" shell wm size 720x1600 >/dev/null 2>&1 || true
"$A" shell wm density 280 >/dev/null 2>&1 || true

# Attente que l'émulateur se calme (tâches de fond après le démarrage) : sinon Android peut déclarer « ne répond pas »
# une appli qui attend simplement le processeur (vu en CI : charge 34, appli à 12 % du CPU). 3 minutes au plus.
charge() { "$A" shell cat /proc/loadavg 2>/dev/null | cut -d' ' -f1; }
for (( t = 0; t < 90; t++ )); do
  c=$(charge); awk -v c="${c:-99}" 'BEGIN { exit !(c < 3) }' && break; sleep 2
done
echo "charge de l'émulateur avant le test : $(charge) (après $((t * 2)) s d'attente)"

"$A" uninstall "$paquet" >/dev/null 2>&1 || true
# source déclarée : Google Play (comme une vraie installation) ; sans Play Store dans l'image, installation simple
"$A" install -r -i com.android.vending "$apk" >/dev/null 2>&1 || "$A" install -r "$apk" || { echec "installation impossible"; exit 1; }
version=$("$A" shell dumpsys package "$paquet" | grep -m1 versionName | tr -d ' \r')
echo "installé : $paquet $version"

# ── 1. Ouverture ───────────────────────────────────────────────────────────────────────────────────────────────
"$A" logcat -c; "$A" logcat -b crash -c 2>/dev/null || true
"$A" shell monkey -p "$paquet" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
sleep "$ATTENTE"
capture 1-ouverture
"$A" logcat -d > "$out/logcat-ouverture.txt" 2>/dev/null || true

p=$(plantage); [ -z "$p" ] || { echo "$p"; echec "l'appli a planté à l'ouverture"; }
anr "à l'ouverture" "$out/logcat-ouverture.txt"
[ -n "$(pid)" ] || echec "l'appli ne tourne plus après ${ATTENTE} s"
pp=$(premier_plan); echo "au premier plan : $pp"
grep -q "$paquet" <<< "$pp" || echec "l'appli n'est pas au premier plan après ${ATTENTE} s"

echo "── WebView après l'ouverture"
webview webview-ouverture; r=$?
[ $r -eq 1 ] && echec "erreur dans le jeu à l'ouverture (voir ci-dessus)"
[ $r -eq 2 ] && echec "inspection de la WebView impossible : le test ne peut pas lire l'état du jeu"

# ── 2. Touchers au hasard ─────────────────────────────────────────────────────────────────────────────────────
if [ ${#echecs[@]} -eq 0 ]; then
  echo "── $TOUCHERS touchers au hasard"
  "$A" logcat -c; "$A" logcat -b crash -c 2>/dev/null || true
  webview webview-touchers --sans-smoke --duree $(( TOUCHERS * 150 / 1000 + 15 )) > "$out/webview-touchers.txt" 2>&1 &
  wv=$!
  # touchers (65 %), glissés (35 %) ; pas de touches système ni de changement d'appli. Pas de pincements : sous
  # Android 15, ils font planter le système de l'émulateur (InputDispatcher, « Split motion event »).
  # Par paquets de 25 : un glissé depuis un bord peut ouvrir le volet des notifications ou revenir à l'accueil
  # (navigation par gestes) ; avant chaque paquet, le volet est refermé et le jeu remis au premier plan (sans relance).
  : > "$out/monkey.txt"; sortis=0
  for (( i = 0; i < TOUCHERS / 25; i++ )); do
    "$A" shell cmd statusbar collapse >/dev/null 2>&1 || true
    if ! premier_plan | grep -q "$paquet"; then
      sortis=$((sortis + 1))
      "$A" shell monkey -p "$paquet" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1; sleep 1
    fi
    "$A" shell monkey -p "$paquet" -s $((42 + i)) --throttle 120 \
        --pct-touch 65 --pct-motion 35 --pct-trackball 0 --pct-nav 0 --pct-majornav 0 --pct-syskeys 0 \
        --pct-appswitch 0 --pct-flip 0 --pct-anyevent 0 --pct-pinchzoom 0 \
        -v 25 >> "$out/monkey.txt" 2>&1
    # seuls le plantage ou l'ANR du jeu comptent (le lanceur d'Android peut ne plus répondre sur l'émulateur lent de la CI)
    grep -qE "// (CRASH|NOT RESPONDING): $paquet " "$out/monkey.txt" && break
  done
  echo "touchers envoyés : $(grep -c 'Events injected' "$out/monkey.txt") paquets de 25 ; jeu remis au premier plan $sortis fois"
  grep -E "CRASH|NOT RESPONDING|Monkey aborted" "$out/monkey.txt" | head -n 5
  sleep 5
  capture 2-apres-touchers
  "$A" logcat -d > "$out/logcat-touchers.txt" 2>/dev/null || true
  wait $wv; r=$?; cat "$out/webview-touchers.txt"
  p=$(plantage); [ -z "$p" ] || { echo "$p"; echec "l'appli a planté pendant les touchers"; }
  grep -qE "// CRASH: $paquet " "$out/monkey.txt" && echec "monkey signale un plantage du jeu"
  anr "pendant les touchers" "$out/logcat-touchers.txt" "$out/monkey.txt"
  autre=$(grep -oE "// (CRASH|NOT RESPONDING): [^ ]+" "$out/monkey.txt" | grep -v "$paquet" | sort -u | paste -sd ' ')
  [ -z "$autre" ] || echo "::warning::hors du jeu (ignoré) : $autre"
  [ -n "$(pid)" ] || echec "l'appli ne tourne plus après les touchers"
  [ $r -eq 1 ] && echec "erreur dans le jeu pendant les touchers (voir ci-dessus)"
fi

# ── Pubs : uniquement des pubs de test ? (signalé, sans échec) ──────────────────────────────────────────────────
pub=$(cat "$out"/logcat-*.txt 2>/dev/null | grep -m1 -oE "This request is sent from a test device|Use RequestConfiguration.Builder\(\)\.setTestDeviceIds[^\"]*" || true)
case "$pub" in
  *"test device"*) echo "pubs : appareil de test (pubs de test seulement)" ;;
  *setTestDeviceIds*) echo "::warning::pubs : l'émulateur n'est PAS reconnu comme appareil de test — $pub" ;;
  *) echo "pubs : aucune requête AdMob vue dans logcat" ;;
esac

{
  echo "### Test d'ouverture — $paquet $version"
  if [ ${#echecs[@]} -eq 0 ]; then echo "Réussi : ouverture et $TOUCHERS touchers sans plantage ni erreur."
  else echo "**Échec**"; printf -- '- %s\n' "${echecs[@]}"; fi
  [ ${#surcharge[@]} -eq 0 ] || { echo "Avertissement (non compté) :"; printf -- '- %s\n' "${surcharge[@]}"; }
  echo "Captures et journaux : artefact « test-appli »."
} >> "$resume"

[ ${#echecs[@]} -eq 0 ] && echo "TEST RÉUSSI" || { echo "TEST EN ÉCHEC : ${#echecs[@]} problème(s)"; exit 1; }
