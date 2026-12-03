// Téléverse un AAB sur Google Play par l'API officielle (Google Play Developer API v3), sans navigateur ni limite de
// 10 Mo. Par défaut, la version créée reste un BROUILLON : rien n'est envoyé à l'examen.
//   node televerser-aab.mjs --paquet com.orbitestudio.<jeu> --aab <fichier.aab> [--piste internal|alpha|beta|production]
//        [--notes "texte fr-FR" | --notes-fichier android/notes/1.1.txt] [--nom "1.1"] [--essai [--code-min N]]
//        [--envoyer [--fraction 0.2]]
// - Clé du compte de service : variable PLAY_API_CLE_JSON (contenu, pour la CI), sinon PLAY_API_CLE (chemin), sinon
//   ~/.orbite-studio/play-api.json. Lue sans jamais être affichée.
// - --essai : vérifie la clé, les droits et le paquet (ouvre puis abandonne une modification), sans rien téléverser.
//   Avec --code-min N : échoue si un bundle de versionCode >= N est déjà sur Google Play (versionCode déjà pris).
// - --notes-fichier : texte fr-FR, ou plusieurs langues balisées comme dans la Play Console (<fr-FR>…</fr-FR>).
// - --envoyer : RÉSERVÉ À LA CI (GitHub Actions, tag android-v* poussé par Kévin = son accord). La version est
//   « completed » (ou « inProgress » avec --fraction) et remplace les versions de la piste ; edits.commit l'envoie
//   alors à l'examen (production) ou aux testeurs (piste interne). Refusé hors de GitHub Actions.
// - Le fichier de mappage R8 joint à l'AAB (BUNDLE-METADATA) est repris par Google Play : rien à envoyer à part.
// Sans dépendance : JWT signé avec node:crypto, fetch de Node 18+.
import { createSign, createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

process.on('uncaughtException', (e) => { console.error(`échec : ${e.message}`); process.exit(1); });
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d; };
const stop = (m) => { console.error(m); process.exit(1); };
const paquet = opt('paquet');
const aab = opt('aab') && resolve(opt('aab'));
const piste = opt('piste', 'internal');
const nomVersion = opt('nom');
const essai = args.includes('--essai');
const envoyer = args.includes('--envoyer');
const fraction = opt('fraction') === undefined ? undefined : Number(opt('fraction'));
const codeMin = opt('code-min') === undefined ? undefined : Number(opt('code-min'));
if (!paquet || (!essai && !aab)) stop('usage : node televerser-aab.mjs --paquet com.orbitestudio.<jeu> --aab <fichier.aab> [--piste internal] [--notes "…" | --notes-fichier f.txt] [--nom "1.1"] [--essai [--code-min N]] [--envoyer [--fraction 0.2]]');
if (aab && !existsSync(aab)) stop(`AAB introuvable : ${aab}`);
if (!['internal', 'alpha', 'beta', 'production'].includes(piste)) stop(`piste inconnue : ${piste}`);
if (envoyer && process.env.GITHUB_ACTIONS !== 'true') stop('--envoyer est réservé à la CI (workflow GitHub déclenché par un tag android-v*). En local, le script ne crée que des brouillons.');
if (fraction !== undefined && !(fraction > 0 && fraction < 1)) stop('--fraction : nombre entre 0 et 1 exclus (ex. 0.2)');
if (fraction !== undefined && !envoyer) stop('--fraction ne sert qu\'avec --envoyer');
if (codeMin !== undefined && !Number.isInteger(codeMin)) stop('--code-min : entier attendu');

// Notes de version : <fr-FR>…</fr-FR><en-US>…</en-US>, ou texte simple (fr-FR). 500 caractères au plus par langue.
function lireNotes() {
  const fichier = opt('notes-fichier');
  const texte = fichier ? readFileSync(resolve(fichier), 'utf8') : opt('notes');
  if (!texte) return undefined;
  const balisees = [...texte.matchAll(/<([a-z]{2,3}(?:-[A-Z]{2})?)>([\s\S]*?)<\/\1>/g)].map(m => ({ language: m[1], text: m[2].trim() }));
  const notes = balisees.length ? balisees : [{ language: 'fr-FR', text: texte.trim() }];
  for (const n of notes) {
    if (!n.text) throw new Error(`notes de version vides (${n.language})`);
    if ([...n.text].length > 500) throw new Error(`notes de version trop longues (${n.language} : ${[...n.text].length} caractères, 500 au plus)`);
  }
  return notes;
}
const notes = lireNotes();

const fichierCle = process.env.PLAY_API_CLE || join(homedir(), '.orbite-studio', 'play-api.json');
if (!process.env.PLAY_API_CLE_JSON && !existsSync(fichierCle)) stop(`clé du compte de service absente : ${fichierCle}\n  (installation une fois par Kévin : voir SKILL.md, « Mise en place »)`);
let cle;
try { cle = JSON.parse(process.env.PLAY_API_CLE_JSON || readFileSync(fichierCle, 'utf8')); } catch { stop('la clé du compte de service n\'est pas un JSON lisible'); }
if (cle.type !== 'service_account' || !cle.private_key || !cle.client_email) stop('la clé n\'est pas une clé de compte de service Google (JSON)');

const b64u = (x) => Buffer.from(x).toString('base64url');
async function jeton() {
  const t = Math.floor(Date.now() / 1000);
  const corps = `${b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64u(JSON.stringify({
    iss: cle.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher',
    aud: 'https://oauth2.googleapis.com/token', iat: t, exp: t + 3600,
  }))}`;
  const signature = createSign('RSA-SHA256').update(corps).sign(cle.private_key, 'base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${corps}.${signature}` }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`jeton refusé (${r.status}) : ${j.error_description || j.error}`);
  return j.access_token;
}

const API = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${paquet}`;
const ENVOI = `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${paquet}`;
let auth;
async function appel(methode, url, corps, entetes = {}) {
  const r = await fetch(url, { method: methode, headers: { Authorization: `Bearer ${auth}`, ...entetes }, body: corps, duplex: corps ? 'half' : undefined });
  const texte = await r.text();
  let j; try { j = texte ? JSON.parse(texte) : {}; } catch { j = { brut: texte.slice(0, 300) }; }
  if (!r.ok) throw new Error(`${methode} ${url.replace(/^https:\/\/[^/]+/, '')} → ${r.status} : ${j.error?.message ?? JSON.stringify(j).slice(0, 300)}`);
  return j;
}

auth = await jeton();
const edit = await appel('POST', `${API}/edits`, '{}', { 'Content-Type': 'application/json' });
console.log(`modification ouverte : ${edit.id} (compte ${cle.client_email.replace(/@.*/, '@…')})`);

if (essai) {
  try {
    const pistes = await appel('GET', `${API}/edits/${edit.id}/tracks`);
    for (const p of pistes.tracks ?? []) console.log(`  piste ${p.track} : ${(p.releases ?? []).map(x => `${x.name ?? '?'} [${x.status}] ${x.versionCodes?.join(',') ?? ''}`).join(' ; ') || '(vide)'}`);
    if (codeMin !== undefined) {
      const bundles = await appel('GET', `${API}/edits/${edit.id}/bundles`);
      const max = Math.max(0, ...(bundles.bundles ?? []).map(b => b.versionCode));
      console.log(`  versionCode le plus haut déjà envoyé : ${max}`);
      if (codeMin <= max) throw new Error(`versionCode ${codeMin} déjà pris (le plus haut envoyé est ${max}) : augmenter versionCode dans android/app/build.gradle`);
    }
  } finally {
    await appel('DELETE', `${API}/edits/${edit.id}`);
  }
  console.log('essai réussi : la clé a les droits sur ce paquet (modification abandonnée, rien changé)');
  process.exit(0);
}

const octets = readFileSync(aab);
console.log(`envoi de ${(octets.length / 1e6).toFixed(1)} Mo (sha256 ${createHash('sha256').update(octets).digest('hex').slice(0, 16)}…)`);
const bundle = await appel('POST', `${ENVOI}/edits/${edit.id}/bundles?uploadType=media`, octets, { 'Content-Type': 'application/octet-stream' });
console.log(`bundle reçu : versionCode ${bundle.versionCode}`);

const release = { versionCodes: [String(bundle.versionCode)], status: envoyer ? (fraction ? 'inProgress' : 'completed') : 'draft' };
if (fraction) release.userFraction = fraction;
if (nomVersion) release.name = nomVersion;
if (notes) release.releaseNotes = notes;
let releases;
if (envoyer) {
  // La nouvelle version remplace celles de la piste : une version en examen est remplacée (l'examen repart sur la
  // nouvelle), un brouillon disparaît, une version publiée reste servie tant que la nouvelle n'est pas validée.
  releases = [release];
} else {
  // Garder les versions déjà sur la piste (une version en cours d'examen ou publiée reste telle quelle) et remplacer
  // seulement un éventuel brouillon : la piste n'a qu'un brouillon à la fois.
  const actuelle = await appel('GET', `${API}/edits/${edit.id}/tracks/${piste}`).catch(() => ({ releases: [] }));
  releases = [...(actuelle.releases ?? []).filter(x => x.status !== 'draft'), release];
}
await appel('PUT', `${API}/edits/${edit.id}/tracks/${piste}`, JSON.stringify({ track: piste, releases }), { 'Content-Type': 'application/json' });
// Sans changesNotSentForReview, edits.commit envoie les modifications à l'examen quand il y en a besoin. Un brouillon,
// lui, n'est jamais examiné.
const fin = await appel('POST', `${API}/edits/${edit.id}:commit`);
if (!envoyer) console.log(`brouillon enregistré sur la piste « ${piste} » (modification ${fin.id}) : versionCode ${bundle.versionCode}. Rien n'est envoyé à l'examen.`);
else if (piste === 'production') console.log(`versionCode ${bundle.versionCode} envoyé à l'examen sur la production${fraction ? ` (déploiement progressif à ${fraction * 100} %)` : ''} (modification ${fin.id}).`);
else console.log(`versionCode ${bundle.versionCode} publié sur la piste « ${piste} »${fraction ? ` à ${fraction * 100} %` : ''} (modification ${fin.id}) : disponible pour ses testeurs après le traitement de Google.`);
