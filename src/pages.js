'use strict';
// Kopie der öffentlichen Website auf GitHub Pages (feste Seiten ohne Server und Datenbank).
// Die laufende Website ruft ihre eigenen öffentlichen Seiten OHNE Login ab und lädt sie als Branch «gh-pages» hoch,
// sobald sich etwas geändert hat. So kann nur hinaus, was ohnehin jede Person ohne Login sieht.
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { getSetting, setSetting, DATA_DIR } = require('./db');
const { siteContent } = require('./site');

const run = promisify(execFile);
const ROOT = path.join(__dirname, '..');
const BRANCH = 'gh-pages';
const EVERY_MINUTES = 5;
const STATIC_HEADER = 'X-Static-Site'; // öffentliche Seiten in der Fassung ohne Formulare und Login anzeigen

const state = { at: null, error: null };
let origin = null; // Adresse der laufenden Website, z.B. http://127.0.0.1:3000
let cookie = '';   // eine einzige anonyme Sitzung für alle Abrufe
let running = null;
let publicUrl = ''; // Adresse der Kopie, z.B. https://name.github.io/Repository (leer = unbekannt)

// ---------- Seiten einsammeln ----------
/** Adresse auf der Website -> Datei in der Kopie. null = gehört nicht zur öffentlichen Website. */
function targetFile(pathname) {
  if (pathname === '/') return 'index.html';
  if (/^\/(verein|anlaesse|mitglied-werden|kontakt|impressum|datenschutz)$/.test(pathname)) return `${pathname.slice(1)}.html`;
  const event = /^\/anlaesse\/(\d+)(\/anmelden)?$/.exec(pathname);
  if (event) return `anlaesse/${event[1]}${event[2] ? '-anmelden' : ''}.html`;
  if (/^\/static\/[\w-]+(\.[\w-]+)+$/.test(pathname) || /^\/fotos\/[\w-]+(\.[\w-]+)+$/.test(pathname)) return pathname.slice(1);
  return null;
}

async function load(pathname, expected = 200) {
  const res = await fetch(origin + pathname, {
    redirect: 'manual', headers: { [STATIC_HEADER]: publicUrl || '1', 'X-Forwarded-Proto': 'https', ...(cookie && { Cookie: cookie }) }, signal: AbortSignal.timeout(30000),
  });
  const set = res.headers.getSetCookie()[0];
  if (set) cookie = set.split(';')[0];
  if (res.status !== expected) throw new Error(`${pathname} antwortet mit ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Links einer Seite auf die Dateien der Kopie umschreiben. found erhält jede verlinkte Adresse. */
function rewriteLinks(body, pathname, prefix, found = () => {}) {
  return Buffer.from(body.toString('utf8').replace(/ (href|src)="(\/[^"]*)"/g, (all, attr, link) => {
    const url = new URL(link, origin);
    const target = targetFile(url.pathname);
    if (!target) throw new Error(`Auf ${pathname} zeigt ein Link auf ${url.pathname}, das ist keine öffentliche Seite`);
    found(url.pathname);
    return ` ${attr}="${prefix}${target}${url.search}${url.hash}"`;
  }));
}

/** Alle öffentlichen Seiten samt Bildern: Map Dateiname -> Inhalt. Folgt den Links ab der Startseite. */
async function collect() {
  publicUrl = await findPublicUrl();
  const files = new Map([['.nojekyll', Buffer.alloc(0)]]);
  const queue = ['/'];
  while (queue.length) {
    const pathname = queue.shift();
    const file = targetFile(pathname);
    if (files.has(file)) continue;
    let body = await load(pathname);
    if (file.endsWith('.html')) {
      // Links relativ machen: Die Kopie liegt unter …github.io/<Repository>/, später evtl. unter einer eigenen Adresse
      body = rewriteLinks(body, pathname, file.includes('/') ? '../' : '', (link) => queue.push(link));
    }
    files.set(file, body);
  }
  // Fehlerseite: GitHub zeigt sie unter jeder falschen Adresse an, deshalb brauchen ihre Links die ganze Adresse
  if (publicUrl) files.set('404.html', rewriteLinks(await load('/404', 404), '/404', `${publicUrl}/`));
  return files;
}

function writeFiles(files, dir) {
  for (const [name, body] of files) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body);
  }
}

function fingerprint(files) {
  const hash = crypto.createHash('sha256');
  for (const name of [...files.keys()].sort()) {
    hash.update(`${name}\0${files.get(name).length}\0`).update(files.get(name));
  }
  return hash.digest('hex');
}

// ---------- Hochladen ----------
function git(args, cwd) {
  // Nie auf eine Passworteingabe warten: Der Zugang zu GitHub muss auf diesem Computer schon eingerichtet sein
  return run('git', args, { cwd, timeout: 5 * 60 * 1000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } });
}

const remoteUrl = async () => (await git(['remote', 'get-url', 'origin'], ROOT)).stdout.trim();

/** Adresse der Kopie bei GitHub Pages, abgeleitet vom Repository. Leer, wenn es keines bei GitHub gibt. */
function pagesUrl(remote) {
  const m = /github\.com[:/]([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(remote);
  return m ? `https://${m[1].toLowerCase()}.github.io/${m[2]}` : '';
}
const findPublicUrl = () => remoteUrl().then(pagesUrl, () => '');

/** Ersetzt den Branch durch einen einzigen Stand ohne Vorgeschichte, damit entfernte Fotos nicht darin liegen bleiben. */
async function upload(files) {
  const url = await remoteUrl();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aag-pages-'));
  try {
    writeFiles(files, dir);
    await git(['init', '-q', '-b', BRANCH], dir);
    await git(['add', '-A'], dir);
    await git([
      '-c', 'user.name=Alumni Academic Gateway', '-c', 'user.email=website@alumni-academic-gateway.invalid', '-c', 'commit.gpgsign=false',
      'commit', '-q', '-m', 'Öffentliche Website (automatisch erstellt)',
    ], dir);
    await git(['push', '-q', '--force', url, `HEAD:refs/heads/${BRANCH}`], dir);
  } finally {
    fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }, () => {});
  }
}

// ---------- Ein- und Ausschalten ----------
// Gemerkt wird der Datenordner: Eine Testkopie der Datenbank in einem anderen Ordner veröffentlicht so nie von selbst.
const pagesEnabled = () => getSetting('pages_data_dir') === DATA_DIR;
const setPagesEnabled = (on) => setSetting('pages_data_dir', on ? DATA_DIR : '');

/** Was vor dem Veröffentlichen noch fehlt, oder null. */
function missing() {
  return siteContent().contact_email ? null : 'Trage zuerst oben die Kontakt-E-Mail ein. Ohne sie kann sich auf den öffentlichen Seiten niemand melden.';
}

function explain(err) {
  if (err.code === 'ENOENT') return 'Das Programm Git wurde auf diesem Computer nicht gefunden.';
  if (err.stderr !== undefined) return 'Das Hochladen zu GitHub hat nicht geklappt. Bitte Internetverbindung und GitHub-Anmeldung auf diesem Computer prüfen.';
  return `Die Seiten konnten nicht erstellt werden: ${err.message}.`;
}

async function update(force) {
  const files = await collect();
  const now = fingerprint(files);
  if (!force && now === getSetting('pages_fingerprint')) return;
  await upload(files);
  setSetting('pages_fingerprint', now);
  setSetting('pages_published_at', new Date().toISOString().slice(0, 19).replace('T', ' '));
}

/** Lädt die öffentlichen Seiten hoch, wenn sich etwas geändert hat. Liefert null oder eine Fehlermeldung. Läuft nie doppelt. */
function publishPages({ force = false } = {}) {
  if (!origin || !pagesEnabled()) return Promise.resolve(null);
  const problem = missing();
  if (problem) { state.error = problem; return Promise.resolve(problem); }
  running ||= update(force)
    .then(() => { state.error = null; })
    .catch((err) => {
      console.error(`[GitHub Pages] ${err.stderr || err.message}`);
      state.error = explain(err);
    })
    .then(() => { running = null; return state.error; });
  return running;
}

/** Regelmässig abgleichen, solange die Website läuft */
function startPages(port) {
  origin = `http://127.0.0.1:${port}`;
  setTimeout(publishPages, 10000).unref();
  setInterval(publishPages, EVERY_MINUTES * 60 * 1000).unref();
}

/** Nur zum Anschauen: schreibt die Kopie einer laufenden Website in einen Ordner, ohne etwas hochzuladen. */
async function exportTo(dir, from) {
  origin = from;
  const files = await collect();
  writeFiles(files, dir);
  return [...files.keys()];
}

/** Nach dem Umzug auf einen eigenen Server: Jede Seite der Kopie leitet auf dieselbe Seite der neuen Adresse weiter, Fotos verschwinden. */
function redirectFiles(names, target) {
  const page = (url) => Buffer.from(`<!DOCTYPE html>
<html lang="de-CH"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Alumni Academic Gateway</title>
<meta http-equiv="refresh" content="0; url=${url}"><link rel="canonical" href="${url}"></head>
<body><p>Unsere Website ist umgezogen: <a href="${url}">${url}</a></p></body></html>
`);
  const files = new Map([['.nojekyll', Buffer.alloc(0)], ['404.html', page(`${target}/`)]]);
  for (const name of names) {
    if (!name.endsWith('.html') || name === '404.html') continue;
    const pathname = name === 'index.html' ? '/' : `/${name.slice(0, -5).replace(/^(anlaesse\/\d+)-anmelden$/, '$1/anmelden')}`;
    files.set(name, page(target + pathname));
  }
  return files;
}

/** Ersetzt die Kopie auf GitHub durch Weiterleitungen und schaltet das automatische Hochladen aus. Die alte Website muss noch laufen. */
async function publishRedirect(target, from) {
  origin = from;
  const files = redirectFiles([...(await collect()).keys()], target);
  setPagesEnabled(false);
  await upload(files);
}

const pagesState = () => ({ enabled: pagesEnabled(), minutes: EVERY_MINUTES, error: state.error, publishedAt: getSetting('pages_published_at') });

module.exports = { STATIC_HEADER, publishPages, startPages, exportTo, pagesState, pagesEnabled, setPagesEnabled, missing, pagesUrl, redirectFiles, publishRedirect };
