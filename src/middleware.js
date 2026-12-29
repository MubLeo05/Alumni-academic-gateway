'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const multer = require('multer');
const { db, UPLOAD_DIR } = require('./db');
const { removeFile, flash, nextPath, loginUrl, refererPath } = require('./helpers');
const { missingVotes } = require('./elections');
const { isTestPhase } = require('./testphase');
const { once } = require('./once');

const USER_SQL = 'SELECT id, username, display_name, email, role, position, account_type, active, must_change_password FROM users WHERE id = ?';

/*
 * Lädt den angemeldeten Benutzer.
 * «Ansicht als …»: Ein Admin kann die Website so sehen wie ein anderes Vorstandsmitglied, ohne sich ab- und
 * anzumelden (gewählt wird das Konto unter Admin → Benutzer, siehe src/routes/admin.js). Dann ist req.user die angesehene Person und req.impersonator der Admin. Im Ansichtsmodus kann
 * nichts verändert werden (siehe readOnlyWhileImpersonating), damit niemand im Namen anderer freigeben,
 * abstimmen oder Erhalt bestätigen kann.
 */
function loadUser(req, res, next) {
  req.user = null;
  req.impersonator = null;
  if (req.session.impersonatorId) {
    const admin = db.prepare(USER_SQL).get(req.session.impersonatorId);
    if (admin && admin.active && admin.role === 'admin') {
      req.impersonator = admin;
    } else {
      // Admin-Recht entzogen oder Konto deaktiviert: Ansichtsmodus und Login beenden
      delete req.session.impersonatorId;
      delete req.session.userId;
    }
  }
  if (req.session.userId) {
    const u = db.prepare(USER_SQL).get(req.session.userId);
    if (u && u.active) req.user = u;
    else if (req.impersonator) {
      req.session.userId = req.impersonator.id;
      delete req.session.impersonatorId;
      req.user = req.impersonator;
      req.impersonator = null;
    } else delete req.session.userId;
  }
  // Offene Nachrichten aus dem Kontaktformular (Zahl in der Navigation des Vorstands)
  res.locals.openMessages = req.user && req.user.account_type === 'vorstand'
    ? db.prepare('SELECT COUNT(*) AS n FROM messages WHERE done_at IS NULL').get().n : 0;
  // Wahlen und Abstimmungen, bei denen die eigene Stimme noch fehlt
  // (in der «Ansicht als …» nicht zeigen, ob jemand schon abgestimmt hat)
  res.locals.openVotes = req.impersonator ? 0 : missingVotes(req.user);
  res.locals.siteTestPhase = isTestPhase();
  res.locals.impersonator = req.impersonator;
  next();
}


/**
 * Im Ansichtsmodus sind nur Lesezugriffe erlaubt (plus Ansicht beenden und Abmelden).
 * Ausnahme Testphase (siehe src/testphase.js): dann darf der Admin im Namen der anderen Person bearbeiten.
 */
function readOnlyWhileImpersonating(req, res, next) {
  res.locals.testPhase = req.impersonator ? isTestPhase() : false;
  if (!req.impersonator || req.method === 'GET' || req.method === 'HEAD') return next();
  if (['/mitgliederbereich/ansicht/beenden', '/mitgliederbereich/logout'].includes(req.path)) return next();
  if (res.locals.testPhase) {
    console.log(`[Testphase] ${req.impersonator.username} als ${req.user.username}: ${req.method} ${req.originalUrl}`);
    return next();
  }
  (req.files || []).forEach((f) => removeFile(f.path));
  if (req.session) {
    if (!req.session.flash) req.session.flash = [];
    req.session.flash.push({
      type: 'error',
      message: `Du siehst die Seite als ${req.user.display_name}. In diesem Modus kann nichts geändert werden. Beende zuerst die Ansicht.`,
    });
  }
  const back = req.get('Referer');
  let target = '/mitgliederbereich';
  try { const u = new URL(back); if (u.host === req.get('host')) target = u.pathname + u.search; } catch { /* ignorieren */ }
  return req.get('Accept') === 'application/json' ? res.status(403).json({ error: 'Ansichtsmodus' }) : res.redirect(target);
}

/*
 * Vereinsmitglieder (Kontotyp «mitglied») sehen nur das Allernötigste:
 * Startseite, eigenes Konto, Dokumente (Statuten, Protokolle), Quittung einreichen, eigene Quittungen (inkl. Beleg) und das Bestätigen
 * der eigenen Rückerstattung. Alles andere (Finanzen, Abstimmungen, Events, Mitglieder, Passwörter, Admin) ist gesperrt.
 */
/** Adresse ohne Schrägstrich am Schluss und in Kleinbuchstaben, weil die Website beides gleich behandelt */
const pathOf = (req) => req.path.toLowerCase().replace(/(.)\/+$/, '$1');
/** Öffentliche Vereinswebsite: ohnehin für alle erreichbar, auch ohne Login */
const isPublic = (p) => !/^\/+mitgliederbereich(\/|$)/.test(p);

function memberAccessGuard(req, res, next) {
  if (!req.user || req.user.account_type !== 'mitglied') return next();
  const p = pathOf(req);
  if (isPublic(p) || p === '/mitgliederbereich' || p.startsWith('/mitgliederbereich/login') || p === '/mitgliederbereich/logout' || p === '/mitgliederbereich/passwort-neu'
    || p.startsWith('/mitgliederbereich/konto') || p === '/mitgliederbereich/ansicht/beenden') return next();
  if (/^\/mitgliederbereich\/anmeldung\/\d+\/(ja|nein)$/.test(p)) return next();
  if (/^\/mitgliederbereich\/wahlen(\/\d+(\/(stimme|kandidatur|kandidatur-zurueck))?)?$/.test(p)) return next();
  if (/^\/mitgliederbereich\/dokumente(\/\d+)?$/.test(p) && req.method === 'GET') return next();
  if (p === '/mitgliederbereich/finanzen/neu' || p === '/mitgliederbereich/finanzen/rueckerstattungen') return next();
  let m = /^\/mitgliederbereich\/finanzen\/(\d+)(?:\/(?:bearbeiten|loeschen|erstattet))?$/.exec(p);
  if (m) {
    const t = db.prepare('SELECT submitted_by FROM transactions WHERE id = ?').get(Number(m[1]));
    if (t && t.submitted_by === req.user.id) return next();
  }
  m = /^\/mitgliederbereich\/dateien\/([\w.-]+)$/.exec(p);
  if (m && db.prepare('SELECT 1 FROM transactions WHERE receipt_file = ? AND submitted_by = ?').get(m[1], req.user.id)) return next();
  m = /^\/mitgliederbereich\/events\/\d+\/abrechnung\/(\d+)\/bestaetigen$/.exec(p);
  if (m && Number(m[1]) === req.user.id) return next();
  return res.status(403).render('error', {
    title: 'Kein Zugriff',
    message: 'Mit einem Mitglieder-Konto kannst du nur Quittungen einreichen und deine Rückerstattungen sehen.',
  });
}

/*
 * Schul-Login (Kontotyp «schule»): nur lesen, und nur der Bereich /mitgliederbereich/schule. Alles, was hier nicht steht, ist gesperrt –
 * auch Wahlen, Abstimmungen, Dokumente, Dateien und neue Seiten, die später dazukommen.
 */
function schoolAccessGuard(req, res, next) {
  if (!req.user || req.user.account_type !== 'schule') return next();
  const p = pathOf(req);
  const reading = req.method === 'GET' || req.method === 'HEAD';
  // Eigenes Konto, An- und Abmelden, «Ansicht als …»
  if (['/mitgliederbereich/login', '/mitgliederbereich/logout', '/mitgliederbereich/konto', '/mitgliederbereich/konto/profil', '/mitgliederbereich/konto/passwort', '/mitgliederbereich/konto/code-app', '/mitgliederbereich/login/code', '/mitgliederbereich/passwort-neu', '/mitgliederbereich/ansicht/beenden'].includes(p)) return next();
  if (p === '/kontakt' || p === '/mitglied-werden') return next(); // öffentliche Formulare
  if (reading && isPublic(p) && !/^\/anlaesse\/[^/]+\/anmelden$/.test(p)) return next();
  if (reading && (p === '/mitgliederbereich' || p === '/mitgliederbereich/schule'
    || /^\/mitgliederbereich\/schule\/abrechnung\/\d+(\/quittung\/\d+)?$/.test(p))) return next();
  return res.status(403).render('error', {
    title: 'Kein Zugriff',
    message: 'Das Login der Schule ist nur zum Lesen: geplante Events, Budgets und Schlussabrechnungen mit den Quittungen.',
  });
}

/**
 * Nicht (mehr) angemeldet: zum Login und danach zurück auf die Seite, zu der man wollte. Wer gerade etwas gespeichert hat,
 * muss wissen, dass es nicht angekommen ist (den Text stellt app.js nach dem Login wieder her).
 */
function askLogin(req, res) {
  if (['GET', 'HEAD'].includes(req.method)) return res.redirect(loginUrl(req.originalUrl));
  if (req.get('Accept') === 'application/json') return res.status(401).json({ error: 'abgemeldet' });
  if (req.originalUrl !== '/mitgliederbereich/logout') {
    flash(req, 'error', 'Deine Anmeldung ist abgelaufen. Es wurde nichts gespeichert. Bitte melde dich an und versuche es nochmals.');
  }
  return res.redirect(loginUrl(refererPath(req)));
}

function requireLogin(req, res, next) {
  if (!req.user) return askLogin(req, res);
  // Wer ein Startpasswort hat, muss es zuerst ändern (nicht im Ansichtsmodus des Admins).
  if (req.user.must_change_password && !req.impersonator && !req.originalUrl.startsWith('/mitgliederbereich/konto')) {
    return res.redirect('/mitgliederbereich/konto');
  }
  next();
}

function forbidden(res) {
  return res.status(403).render('error', {
    title: 'Kein Zugriff',
    message: 'Für diese Aktion fehlen dir die Berechtigungen.',
  });
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.redirect('/mitgliederbereich/login');
    if (!roles.includes(req.user.role)) return forbidden(res);
    next();
  };
}

// ---------- CSRF-Schutz ----------
// Alle Adressen mit withUpload/withUploads. Neue Upload-Formulare hier eintragen, sonst werden sie abgelehnt.
const UPLOAD_PATHS = [
  /^\/mitgliederbereich\/finanzen\/(neu|\d+\/bearbeiten)$/,
  /^\/mitgliederbereich\/abstimmungen\/neu$/,
  /^\/mitgliederbereich\/dokumente$/,
  /^\/mitgliederbereich\/admin\/website\/vorstand\/\d+\/foto$/,
  /^\/mitgliederbereich\/events\/\d+\/(dateien|titelbild|rueckblick\/fotos)$/,
];

// Der Schlüssel im Formular ist bei jedem Aufbau einer Seite ein anderer: Zufallszahl und Prüfsumme mit dem Geheimnis der Sitzung.
// So lässt sich ein mehrfach abgeschicktes Formular erkennen (siehe src/once.js).
const signToken = (nonce, secret) => `${nonce}.${crypto.createHmac('sha256', secret).update(nonce).digest('hex')}`;

function validToken(req) {
  const token = req.body && req.body._csrf;
  if (typeof token !== 'string' || !req.session.csrf) return false;
  const expected = Buffer.from(signToken(token.split('.')[0], req.session.csrf));
  const given = Buffer.from(token);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

// Diese Formulare zeigen bei einem abgelaufenen Schlüssel selbst eine Meldung und behalten die Eingaben (req.formExpired).
// Ihre Routen dürfen dann nichts speichern!
const KEEPS_INPUT = /^\/(kontakt|mitglied-werden|anlaesse\/[^/]+\/anmelden|mitgliederbereich\/login)$/;
const EXPIRED = 'Die Seite war zu lange offen oder du hast dich inzwischen an- oder abgemeldet. Deine Eingaben sind noch da. Bitte prüfe sie und schick das Formular nochmals ab.';

function csrf(req, res, next) {
  // Der Schlüssel (und damit Sitzung und Cookie) entsteht erst, wenn eine Seite ein Formular zeigt
  let token;
  res.locals.csrf = {
    toString() {
      if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
      return token ||= signToken(crypto.randomBytes(12).toString('hex'), req.session.csrf);
    },
  };
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  // Formulare mit Datei werden erst nach dem Upload-Parser geprüft (siehe withUpload). Das gilt nur für diese Adressen:
  // Überall sonst würde niemand mehr nachprüfen.
  if (req.is('multipart/form-data') && UPLOAD_PATHS.some((re) => re.test(req.path))) return next();
  verifyCsrf(req, res, next);
}

function verifyCsrf(req, res, next) {
  if (validToken(req)) return next();
  if (req.body && KEEPS_INPUT.test(pathOf(req))) { req.formExpired = EXPIRED; return next(); }
  if (!req.user && pathOf(req) === '/mitgliederbereich/logout') return res.redirect('/mitgliederbereich/login'); // schon abgemeldet
  if (req.file) removeFile(req.file.path);
  (req.files || []).forEach((f) => removeFile(f.path));
  if (!isPublic(pathOf(req)) && !req.user) return askLogin(req, res);
  const back = nextPath(refererPath(req));
  res.status(403).render('error', {
    title: 'Ungültige Anfrage',
    message: 'Das Formular ist abgelaufen, es wurde nichts gespeichert. Das passiert, wenn du dich inzwischen neu angemeldet oder das Konto gewechselt hast. Öffne das Formular nochmals und versuche es erneut.',
    formExpired: true, back,
  });
}

// ---------- Datei-Uploads (Quittungen, Berichte) ----------
/** Der Upload-Parser liefert Dateinamen als Latin-1; Umlaute (z.B. «Präsentation») korrekt als UTF-8 lesen. */
function fixName(file) {
  const fixed = Buffer.from(file.originalname, 'latin1').toString('utf8');
  if (!fixed.includes('\uFFFD')) file.originalname = fixed;
}

// Ohne HEIC (Fotoformat des iPhones): Das können viele Computer nicht anzeigen. Der Browser wandelt solche Fotos vorher in JPG um (app.js).
const ALLOWED_EXT = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.webp']);
const MAX_MB = 10;

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      cb(null, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`);
    },
  }),
  limits: { fileSize: MAX_MB * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    fixName(file);
    const ext = path.extname(file.originalname).toLowerCase();
    if (ALLOWED_EXT.has(ext)) return cb(null, true);
    const err = new Error(['.heic', '.heif'].includes(ext)
      ? 'HEIC-Fotos können nicht alle Computer anzeigen. Speichere das Foto als JPG oder mach davon einen Screenshot, und lade das hoch.'
      : 'Nur PDF- oder Bilddateien (JPG, PNG, WEBP) sind erlaubt.');
    err.code = 'BAD_TYPE';
    cb(err);
  },
});

/** Liefert Middleware: Datei verarbeiten, dann CSRF prüfen. Fehler landen in req.uploadError. */
function withUpload(field) {
  return [
    (req, res, next) =>
      upload.single(field)(req, res, (err) => {
        if (err) {
          req.uploadError = err.code === 'LIMIT_FILE_SIZE'
            ? `Die Datei ist zu gross (max. ${MAX_MB} MB).`
            : err.code === 'BAD_TYPE' ? err.message : 'Upload fehlgeschlagen.';
          if (req.file) removeFile(req.file.path);
          req.file = undefined;
        }
        next();
      }),
    verifyCsrf,
    once,
  ];
}

// ---------- Mehrere Dateien (Ordner pro Event) ----------
// Keine HTML-, SVG- oder Programmdateien: die könnten im Browser Code ausführen.
const DOC_EXT = new Set([
  ...ALLOWED_EXT, '.heic', '.heif', '.gif', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.ods', '.odp',
  '.txt', '.csv', '.zip', '.mp4', '.mov', '.mp3', '.key', '.pages', '.numbers', '.ai', '.psd', '.indd',
]);
const DOCS_MAX_MB = 50;
const DOCS_MAX_FILES = 20;

const docsUpload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      cb(null, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`);
    },
  }),
  limits: { fileSize: DOCS_MAX_MB * 1024 * 1024, files: DOCS_MAX_FILES },
  fileFilter: (req, file, cb) => {
    fixName(file);
    if (DOC_EXT.has(path.extname(file.originalname).toLowerCase())) return cb(null, true);
    const err = new Error(`Dateityp von «${file.originalname}» ist nicht erlaubt.`);
    err.code = 'BAD_TYPE';
    cb(err);
  },
});

/** Wie withUpload, aber für mehrere Dateien in req.files. */
function withUploads(field) {
  return [
    (req, res, next) =>
      docsUpload.array(field, DOCS_MAX_FILES)(req, res, (err) => {
        if (err) {
          req.uploadError = err.code === 'LIMIT_FILE_SIZE' ? `Eine Datei ist zu gross (max. ${DOCS_MAX_MB} MB).`
            : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE' ? `Maximal ${DOCS_MAX_FILES} Dateien auf einmal.`
            : err.code === 'BAD_TYPE' ? err.message : 'Upload fehlgeschlagen.';
          (req.files || []).forEach((f) => removeFile(f.path));
          req.files = [];
        }
        next();
      }),
    verifyCsrf,
    once,
  ];
}

module.exports = { askLogin, loadUser, readOnlyWhileImpersonating, memberAccessGuard, schoolAccessGuard, requireLogin, requireRole, forbidden, csrf, verifyCsrf, withUpload, withUploads, DOC_EXT };
