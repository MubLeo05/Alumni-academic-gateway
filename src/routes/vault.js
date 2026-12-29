'use strict';
// Passwort-Speicher für gemeinsame Vereinskonten (Instagram, E-Mail, Webseite …).
const express = require('express');
const bcrypt = require('bcryptjs');
const { db } = require('../db');
const { forbidden } = require('../middleware');
const { isAdmin } = require('../permissions');
const { encrypt, decrypt } = require('../vault');
const { flash, str, stamp, isStale, staleMessage } = require('../helpers');

const router = express.Router();
const UNLOCK_MINUTES = 10;

// Seiten mit Passwörtern nie im Browser-Cache ablegen
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

function log(req, action, entry) {
  db.prepare('INSERT INTO vault_log (entry_id, service, user_id, action) VALUES (?, ?, ?, ?)')
    .run(entry ? entry.id : null, entry ? entry.service : null, req.user.id, action);
}

const isUnlocked = (req) => (req.session.vaultUntil || 0) > Date.now();

// Vor jedem Zugriff muss das eigene Login-Passwort nochmals eingegeben werden (gilt 10 Minuten).
function requireUnlock(req, res, next) {
  if (isUnlocked(req)) return next();
  if (req.method === 'GET') return res.render('vault/unlock', { title: 'Passwort-Speicher' });
  if (req.get('Accept') === 'application/json') return res.status(401).json({ error: 'gesperrt' });
  flash(req, 'error', 'Der Passwort-Speicher ist gesperrt. Bitte entsperre ihn mit deinem Passwort.');
  return res.redirect('/mitgliederbereich/passwoerter');
}

router.post('/entsperren', (req, res) => {
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  const pw = typeof req.body.password === 'string' ? req.body.password : '';
  if (!bcrypt.compareSync(pw, row.password_hash)) {
    log(req, 'entsperren fehlgeschlagen');
    res.locals.flash = [{ type: 'error', message: 'Das Passwort ist falsch.' }];
    return res.status(401).render('vault/unlock', { title: 'Passwort-Speicher' });
  }
  req.session.vaultUntil = Date.now() + UNLOCK_MINUTES * 60 * 1000;
  log(req, 'entsperrt');
  res.redirect('/mitgliederbereich/passwoerter');
});

router.post('/sperren', (req, res) => {
  delete req.session.vaultUntil;
  res.redirect('/mitgliederbereich');
});

router.use(requireUnlock);

router.get('/', (req, res) => {
  const entries = db
    .prepare(
      `SELECT v.id, v.service, v.url, v.username, v.updated_at, v.note_enc IS NOT NULL AS has_note, u.display_name AS updater
       FROM vault_entries v LEFT JOIN users u ON u.id = v.updated_by ORDER BY v.service COLLATE NOCASE`
    )
    .all();
  const logRows = isAdmin(req.user)
    ? db.prepare(
      `SELECT l.*, u.display_name FROM vault_log l LEFT JOIN users u ON u.id = l.user_id ORDER BY l.id DESC LIMIT 50`
    ).all()
    : [];
  res.render('vault/index', {
    title: 'Passwort-Speicher', entries, logRows,
    minutesLeft: Math.max(1, Math.round((req.session.vaultUntil - Date.now()) / 60000)),
  });
});

function readEntry(req) {
  return {
    service: str(req.body.service, 120),
    url: str(req.body.url, 300),
    username: str(req.body.username, 200),
    secret: typeof req.body.secret === 'string' ? req.body.secret.slice(0, 500) : '',
    note: str(req.body.note, 4000),
  };
}

router.get('/neu', (req, res) => {
  res.render('vault/form', { title: 'Neuer Eintrag', v: {}, isNew: true });
});

router.post('/neu', (req, res) => {
  const v = readEntry(req);
  if (!v.service || !v.secret) {
    res.locals.flash = [{ type: 'error', message: 'Bitte gib mindestens Dienst und Passwort an.' }];
    return res.status(400).render('vault/form', { title: 'Neuer Eintrag', v: { ...v, secret: '' }, isNew: true });
  }
  const info = db
    .prepare('INSERT INTO vault_entries (service, url, username, secret_enc, note_enc, updated_by) VALUES (?, ?, ?, ?, ?, ?)')
    .run(v.service, v.url || null, v.username || null, encrypt(v.secret), v.note ? encrypt(v.note) : null, req.user.id);
  log(req, 'erstellt', { id: info.lastInsertRowid, service: v.service });
  flash(req, 'success', `«${v.service}» gespeichert.`);
  res.redirect('/mitgliederbereich/passwoerter');
});

function loadEntry(req, res) {
  const v = db.prepare('SELECT * FROM vault_entries WHERE id = ?').get(Number(req.params.id));
  if (!v) res.status(404).render('error', { title: 'Nicht gefunden', message: 'Eintrag nicht gefunden.' });
  return v;
}

// Passwort anzeigen: wird protokolliert
router.post('/:id/anzeigen', (req, res) => {
  const v = loadEntry(req, res);
  if (!v) return;
  log(req, 'angezeigt', v);
  const data = { secret: decrypt(v.secret_enc), note: v.note_enc ? decrypt(v.note_enc) : '' };
  if (req.get('Accept') === 'application/json') return res.json(data);
  res.render('vault/show', { title: v.service, v, ...data });
});

const savedNote = (v) => (v.note_enc ? decrypt(v.note_enc) : '');
const entryStamp = (v) => stamp(v.service, v.url, v.username, v.secret_enc, savedNote(v));

router.get('/:id/bearbeiten', (req, res) => {
  const v = loadEntry(req, res);
  if (!v) return;
  res.render('vault/form', {
    title: `${v.service} bearbeiten`, isNew: false, seen: entryStamp(v),
    v: { ...v, note: savedNote(v) },
  });
});

router.post('/:id/bearbeiten', (req, res) => {
  const existing = loadEntry(req, res);
  if (!existing) return;
  const v = readEntry(req);
  const error = v.service ? null : 'Bitte gib den Dienst an.';
  const stale = !error && isStale(req, entryStamp(existing)) ? staleMessage('Dieser Eintrag', {
    Dienst: [existing.service, v.service], Webseite: [existing.url, v.url], Benutzername: [existing.username, v.username], Notiz: [savedNote(existing), v.note],
  }) : null;
  if (error || stale) {
    // Ein eingegebenes Passwort nie zurückschicken
    res.locals.flash = [{ type: 'error', message: `${error || stale}${v.secret ? ' Das neue Passwort musst du nochmals eingeben.' : ''}` }];
    return res.status(error ? 400 : 409).render('vault/form', {
      title: `${existing.service} bearbeiten`, isNew: false, seen: stale ? entryStamp(existing) : str(req.body.seen, 40) || entryStamp(existing),
      v: { ...existing, ...v, secret: '' },
    });
  }
  // Leeres Passwortfeld = altes Passwort behalten
  db.prepare(
    `UPDATE vault_entries SET service = ?, url = ?, username = ?, secret_enc = ?, note_enc = ?, updated_by = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    v.service, v.url || null, v.username || null, v.secret ? encrypt(v.secret) : existing.secret_enc,
    v.note ? encrypt(v.note) : null, req.user.id, existing.id
  );
  log(req, v.secret ? 'Passwort geändert' : 'bearbeitet', { id: existing.id, service: v.service });
  flash(req, 'success', `«${v.service}» gespeichert.`);
  res.redirect('/mitgliederbereich/passwoerter');
});

router.post('/:id/loeschen', (req, res) => {
  if (!isAdmin(req.user)) return forbidden(res);
  const v = loadEntry(req, res);
  if (!v) return;
  db.prepare('DELETE FROM vault_entries WHERE id = ?').run(v.id);
  log(req, 'gelöscht', v);
  flash(req, 'success', `«${v.service}» gelöscht.`);
  res.redirect('/mitgliederbereich/passwoerter');
});

module.exports = router;
