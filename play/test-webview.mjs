// Lit l'état du jeu dans la WebView de l'appli, par le protocole DevTools (port déjà relié par adb forward) :
//   node test-webview.mjs --port 9222 [--duree 60] [--sans-smoke] [--rapport fichier.json]
// 1. erreurs JavaScript non rattrapées (y compris celles d'avant la connexion : V8 les rejoue à Runtime.enable) ;
// 2. texte affiché : message d'échec de démarrage du jeu (« n'a pas pu démarrer », …) ;
// 3. parcours propre au jeu, s'il existe : window.__smoke() (promesse ; « ok » ou objet {ok, detail}).
// Avec --duree N, reste connecté N secondes de plus (pendant les touchers de monkey) et compte les erreurs survenues.
// Code de sortie 1 si une erreur est trouvée. Node 22 (WebSocket et fetch intégrés), sans dépendance.
import { writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const port = Number(opt('port', 9222));
const duree = Number(opt('duree', 0));
const rapport = opt('rapport');

// Textes d'échec affichés par les jeux du studio (clé i18n app.erreur et équivalents anglais)
const ECHEC = /n[’']a pas pu démarrer|could not start|failed to start|erreur de chargement/i;
// Erreurs sans rapport avec le jeu, attendues dans l'émulateur (pas de compte Google, réseau de la CI)
const IGNORE = /adsbygoogle|googlesyndication|doubleclick|BillingClient|billing|ERR_NAME_NOT_RESOLVED|net::ERR_/i;

const res = { erreurs: [], consoleErreurs: [], texteEchec: null, smoke: null, url: null };

const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = pages.find(p => p.type === 'page') ?? pages[0];
if (!page) { console.error('aucune page dans la WebView'); process.exit(1); }
res.url = page.url;

const ws = new WebSocket(page.webSocketDebuggerUrl);
let n = 0; const attente = new Map();
const cmd = (method, params = {}) => new Promise((ok, ko) => {
  const id = ++n; attente.set(id, { ok, ko }); ws.send(JSON.stringify({ id, method, params }));
});
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && attente.has(d.id)) {
    const a = attente.get(d.id); attente.delete(d.id);
    return d.error ? a.ko(new Error(d.error.message)) : a.ok(d.result);
  }
  if (d.method === 'Runtime.exceptionThrown') {
    const e = d.params.exceptionDetails;
    const texte = `${e.exception?.description ?? e.text}`.split('\n').slice(0, 3).join(' | ');
    if (!IGNORE.test(texte)) res.erreurs.push(`${texte} (${e.url ?? ''}:${e.lineNumber ?? ''})`);
  }
  if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') {
    const val = a => a.value !== undefined ? (typeof a.value === 'object' ? JSON.stringify(a.value) : a.value)
      : a.preview ? `{${a.preview.properties.map(p => `${p.name}: ${p.value}`).join(', ')}}` : a.description ?? '';
    const texte = d.params.args.map(val).join(' ').slice(0, 300);
    if (!IGNORE.test(texte)) res.consoleErreurs.push(texte);
  }
};
await new Promise((ok, ko) => { ws.onopen = ok; ws.onerror = () => ko(new Error('connexion DevTools impossible')); });

const evaluer = async (expression, awaitPromise = false, timeout = 30000) => {
  const r = await cmd('Runtime.evaluate', { expression, awaitPromise, returnByValue: true, timeout });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};

await cmd('Runtime.enable');
await new Promise(r => setTimeout(r, 1000)); // laisse arriver les erreurs rejouées

const verifierTexte = async () => {
  const texte = await evaluer('document.body ? document.body.innerText : ""');
  const m = ECHEC.exec(texte ?? '');
  if (m) res.texteEchec = (texte.slice(Math.max(0, m.index - 60), m.index + 120)).replace(/\s+/g, ' ').trim();
};
if (duree === 0) await verifierTexte();

if (!args.includes('--sans-smoke') && await evaluer('typeof window.__smoke === "function"')) {
  try {
    const v = await evaluer('Promise.resolve(window.__smoke()).then(v => typeof v === "object" ? JSON.stringify(v) : String(v))', true, 60000);
    let ok = v === 'ok' || v === 'true'; let detail = v;
    try { const o = JSON.parse(v); if (o && typeof o === 'object') { ok = !!o.ok; detail = o.detail ?? v; } } catch {}
    res.smoke = { ok, detail };
  } catch (e) { res.smoke = { ok: false, detail: e.message }; }
}

if (duree > 0) {
  // la page peut se recharger ou la connexion se couper pendant les touchers : on garde ce qui a été reçu
  let ferme = false;
  await new Promise(r => { setTimeout(r, duree * 1000); ws.onclose = () => { ferme = true; r(); }; });
  if (!ferme) await verifierTexte().catch(e => console.log(`texte illisible après les touchers : ${e.message}`));
}
try { ws.close(); } catch {}

const echec = res.erreurs.length > 0 || !!res.texteEchec || (res.smoke && !res.smoke.ok);
res.echec = echec;
if (rapport) writeFileSync(rapport, JSON.stringify(res, null, 1));
console.log(`page : ${res.url}`);
console.log(`erreurs JS non rattrapées : ${res.erreurs.length}`); res.erreurs.forEach(e => console.log(`  - ${e}`));
if (res.consoleErreurs.length) {
  console.log(`console.error (signalées, sans échec) : ${res.consoleErreurs.length}`);
  res.consoleErreurs.slice(0, 10).forEach(e => console.log(`  - ${e}`));
}
console.log(`message d'échec à l'écran : ${res.texteEchec ?? 'aucun'}`);
console.log(`parcours du jeu (window.__smoke) : ${res.smoke ? (res.smoke.ok ? 'réussi' : 'ÉCHEC') + ` — ${res.smoke.detail}` : 'absent'}`);
process.exit(echec ? 1 : 0);
