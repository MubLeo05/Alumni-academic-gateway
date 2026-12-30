'use strict';
const path = require('node:path');
const { ONLINE, PUBLIC_URL, TRUST_PROXY, COOKIE_SECURE, requireHttps } = require('./online'); // vor express laden
const crypto = require('node:crypto');
const express = require('express');
const compression = require('compression');
const session = require('express-session');
const bcrypt = require('bcryptjs');

const { db, getSetting, setSetting, UPLOAD_DIR } = require('./db');
const SqliteStore = require('./session-store')(session);
const { loadUser, readOnlyWhileImpersonating, memberAccessGuard, schoolAccessGuard, requireLogin, csrf } = require('./middleware');
const { locals, randomPassword, assetVersion } = require('./helpers');
const { once } = require('./once');
const { startInbox } = require('./inbox');
const { startPages } = require('./pages');
const { startBackups } = require('./backup');

const PORT = Number(process.env.PORT) || 3000;

// ---------- Erststart: Session-Secret und Admin-Konto ----------
function sessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  let secret = getSetting('session_secret');
  if (!secret) {
    secret = crypto.randomBytes(48).toString('hex');
    setSetting('session_secret', secret);
  }
  return secret;
}

function ensureAdmin() {
  const count = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (count > 0) return;
  const username = process.env.ADMIN_USERNAME || 'l.muttersbach';
  // Mit ADMIN_PASSWORD gilt das Passwort direkt; sonst Zufallspasswort, das beim ersten Login geändert werden muss.
  const fixedPassword = !!process.env.ADMIN_PASSWORD;
  const password = process.env.ADMIN_PASSWORD || randomPassword();
  db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, must_change_password)
     VALUES (?, ?, ?, 'admin', ?)`
  ).run(username, 'Administrator', bcrypt.hashSync(password, 12), fixedPassword ? 0 : 1);
  console.log('\n========================================================');
  console.log(' Admin-Konto wurde erstellt');
  console.log(`   Benutzername: ${username}`);
  if (!fixedPassword) {
    console.log(`   Startpasswort: ${password}`);
    console.log(' Beim ersten Login musst du ein eigenes Passwort setzen.');
  }
  console.log('========================================================\n');
}

ensureAdmin();

// ---------- App ----------
const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
app.disable('x-powered-by');
app.set('env', 'production'); // Express zeigt sonst bei Fehlern Programmcode und Ordnerpfade
// Angaben zu HTTPS und Besucheradresse nur vom vorgeschalteten Server glauben (siehe src/online.js),
// ohne Einstellung nur von diesem Computer selbst, z.B. vom Tunnel (npm run tunnel).
app.set('trust proxy', TRUST_PROXY);

// Für die Überwachung: Läuft die Website, und antwortet die Datenbank?
app.get('/gesund', (req, res) => {
  db.prepare('SELECT 1').get();
  res.set('Cache-Control', 'no-store').type('text').send('ok\n');
});
app.use(requireHttps);

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy':
      "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; form-action 'self'",
  });
  next();
});

app.use(compression());
app.use('/static', express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));
// Alte Adressen (Lesezeichen, verschickte Links): Diese Seiten lagen früher direkt unter /, z.B. /events
app.get(
  /^\/(login|konto|schule|abstimmungen|finanzen|mitglieder|passwoerter|events|wahlen|dokumente|nachrichten|admin|dateien)(\/|$)/,
  (req, res) => res.redirect('/mitgliederbereich' + req.originalUrl)
);
app.get('/favicon.ico', (req, res) => res.redirect('/static/logo-128.png'));
// Interne Seiten nie im Browser oder unterwegs speichern (z.B. «Zurück» nach dem Abmelden) und nicht in Suchmaschinen zeigen
app.use('/mitgliederbereich', (req, res, next) => {
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
  next();
});
app.get('/vorstand', (req, res) => res.redirect('/mitgliederbereich'));
// Adressen der Kopie auf GitHub Pages (src/pages.js), falls jemand sie mit der neuen Adresse davor öffnet
app.get(/^\/(index|verein|verein\/fotos|anlaesse|mitglied-werden|kontakt|impressum|datenschutz)\.html$/, (req, res) => res.redirect(301, req.params[0] === 'index' ? '/' : `/${req.params[0]}`));
app.get(/^\/anlaesse\/(\d+)(-anmelden)?\.html$/, (req, res) => res.redirect(301, `/anlaesse/${req.params[0]}${req.params[1] ? '/anmelden' : ''}`));
app.use(express.urlencoded({ extended: false, limit: '500kb' }));
app.use(once); // vor der Sitzung, damit die Wiederholung den Stand nach der ersten Anfrage sieht
app.use(
  session({
    store: new SqliteStore(),
    secret: sessionSecret(),
    name: 'aag.sid',
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      // 'auto': über HTTPS (Tunnel, Hosting) nur verschlüsselt senden; im Heimnetz über http geht es trotzdem
      secure: COOKIE_SECURE,
      maxAge: 1000 * 60 * 60 * 12, // 12 Stunden
    },
  })
);
app.use(loadUser);
app.use(locals);
app.use(readOnlyWhileImpersonating);
app.use(csrf);
app.use(memberAccessGuard);
app.use(schoolAccessGuard);

// ---------- Routen ----------
// Öffentliche Vereinswebsite (ohne Login)
app.use('/', require('./routes/public'));

// Mitgliederbereich: alles unter /mitgliederbereich/, z.B. /mitgliederbereich/events
const members = express.Router();
members.use(require('./routes/auth')); // Login und eigenes Konto
members.use(requireLogin); // ab hier nur noch mit Login
members.use('/', require('./routes/dashboard'));
members.use('/schule', require('./routes/school'));
members.use('/abstimmungen', require('./routes/polls'));
members.use('/finanzen/budgets', require('./routes/budgets'));
members.use('/finanzen', require('./routes/finance'));
members.use('/mitglieder', require('./routes/members'));
members.use('/passwoerter', require('./routes/vault'));
members.use('/events', require('./routes/events'));
members.use('/wahlen', require('./routes/elections'));
members.use('/dokumente', require('./routes/documents'));
members.use('/nachrichten', require('./routes/messages'));
members.use('/admin', require('./routes/admin'));

// Hochgeladene Dateien nur für eingeloggte Personen ausliefern.
members.get('/dateien/:name', (req, res) => {
  const name = req.params.name;
  if (!/^[\w.-]+$/.test(name)) return res.status(404).end();
  // Nur PDFs und Bilder direkt im Browser anzeigen, alles andere herunterladen
  const inline = /\.(pdf|jpe?g|png|webp|gif)$/i.test(name);
  res.sendFile(path.join(UPLOAD_DIR, name), { headers: { 'Content-Disposition': inline ? 'inline' : 'attachment' } }, (err) => {
    if (err && !res.headersSent) res.status(404).render('error', { title: 'Nicht gefunden', message: 'Datei nicht gefunden.' });
  });
});

app.use('/mitgliederbereich', members);

app.use((req, res) => {
  // Öffentliche Adressen: Fehlerseite im Aussehen der Vereinswebsite
  if (!/^\/mitgliederbereich(\/|$)/.test(req.path)) return res.status(404).render('public/404', { title: 'Seite nicht gefunden', page: '404' });
  res.status(404).render('error', { title: 'Nicht gefunden', message: 'Diese Seite gibt es nicht.' });
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) console.error(err);
  // Der Fehler kann auftreten, bevor die Angaben für die Seiten bereitstehen
  res.locals = { assetVersion: assetVersion(), currentUser: null, impersonator: null, siteTestPhase: false, flash: [], ...res.locals };
  const message = status === 413 ? 'Das war zu viel Text auf einmal. Bitte kürze ihn und versuche es nochmals.'
    : status === 500 ? 'Da ist etwas schiefgelaufen. Bitte versuche es nochmals.' : 'Diese Anfrage konnte nicht gelesen werden. Bitte lade die Seite neu und versuche es nochmals.';
  res.status(status).render('error', { title: 'Fehler', message }, (renderError, html) => {
    if (!renderError) return res.send(html);
    console.error(renderError);
    res.type('text').send(message);
  });
});

const server = app.listen(PORT, process.env.HOST || undefined, (err) => {
  if (err) {
    console.error(err.code === 'EADDRINUSE' ? `Port ${PORT} ist schon besetzt. Läuft die Website bereits?` : `Start fehlgeschlagen: ${err.message}`);
    process.exit(1);
  }
  console.log(`Alumni Academic Gateway läuft auf http://localhost:${PORT}${ONLINE ? ` (online unter ${PUBLIC_URL})` : ''}`);
  if (process.env.COOKIE_SECURE === 'true' && TRUST_PROXY === 'loopback') {
    console.error('Achtung: COOKIE_SECURE ohne TRUST_PROXY. Steht der vorgeschaltete Server nicht auf diesem Computer, klappt kein Login. Besser nur PUBLIC_URL setzen.');
  }
  startInbox();
  startPages(PORT);
  startBackups();
});

// ---------- Beenden ----------
// Neustart durch den Hosting-Anbieter oder Ctrl + C: laufende Anfragen noch beantworten, dann die Datenbank sauber schliessen.
let stopping = false;
function stop() {
  if (stopping) process.exit(0); // zweites Mal: sofort
  stopping = true;
  server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 10000).unref();
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
