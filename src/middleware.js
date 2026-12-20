'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const multer = require('multer');
const { db, UPLOAD_DIR } = require('./db');
const { removeFile } = require('./helpers');

function loadUser(req, res, next) {
  req.user = null;
  if (req.session.userId) {
    const u = db
      .prepare('SELECT id, username, display_name, email, role, position, active, must_change_password FROM users WHERE id = ?')
      .get(req.session.userId);
    if (u && u.active) req.user = u;
    else delete req.session.userId;
  }
  next();
}

function requireLogin(req, res, next) {
  if (!req.user) return res.redirect('/login');
  // Wer ein Startpasswort hat, muss es zuerst ändern.
  if (req.user.must_change_password && !req.originalUrl.startsWith('/konto')) {
    return res.redirect('/konto');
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
    if (!req.user) return res.redirect('/login');
    if (!roles.includes(req.user.role)) return forbidden(res);
    next();
  };
}

// ---------- CSRF-Schutz ----------
function csrf(req, res, next) {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  res.locals.csrf = req.session.csrf;
  // Multipart-Formulare werden erst nach dem Upload-Parser geprüft (siehe withUpload).
  if (req.method === 'POST' && !req.is('multipart/form-data')) return verifyCsrf(req, res, next);
  next();
}

function verifyCsrf(req, res, next) {
  const token = req.body && req.body._csrf;
  const expected = req.session.csrf || '';
  if (
    typeof token === 'string' &&
    token.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected))
  ) {
    return next();
  }
  if (req.file) removeFile(req.file.path);
  (req.files || []).forEach((f) => removeFile(f.path));
  res.status(403).render('error', {
    title: 'Ungültige Anfrage',
    message: 'Das Formular ist abgelaufen. Bitte lade die Seite neu und versuche es nochmals.',
  });
}

// ---------- Datei-Uploads (Quittungen, Berichte) ----------
/** Der Upload-Parser liefert Dateinamen als Latin-1; Umlaute (z.B. «Präsentation») korrekt als UTF-8 lesen. */
function fixName(file) {
  const fixed = Buffer.from(file.originalname, 'latin1').toString('utf8');
  if (!fixed.includes('\uFFFD')) file.originalname = fixed;
}

const ALLOWED_EXT = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif']);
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
    const err = new Error('Nur PDF- oder Bilddateien (JPG, PNG, WEBP, HEIC) sind erlaubt.');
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
  ];
}

// ---------- Mehrere Dateien (Ordner pro Event) ----------
// Keine HTML-, SVG- oder Programmdateien: die könnten im Browser Code ausführen.
const DOC_EXT = new Set([
  ...ALLOWED_EXT, '.gif', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.ods', '.odp',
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
  ];
}

module.exports = { loadUser, requireLogin, requireRole, forbidden, csrf, verifyCsrf, withUpload, withUploads, DOC_EXT };
