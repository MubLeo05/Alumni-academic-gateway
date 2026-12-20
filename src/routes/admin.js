'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { db, getSetting, setSetting } = require('../db');
const { requireRole } = require('../middleware');
const { flash, str, randomPassword, parseAmount, centsToInput, isIsoDate, ROLE_LABELS } = require('../helpers');

const router = express.Router();
router.use(requireRole('admin'));

const USERNAME_RE = /^[a-zA-Z0-9._-]{3,40}$/;

function otherActiveAdmins(userId) {
  return db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND id != ?").get(userId).n;
}

// ---------- Benutzer ----------
router.get('/', (req, res) => res.redirect('/admin/benutzer'));

router.get('/benutzer', (req, res) => {
  const users = db
    .prepare('SELECT id, username, display_name, email, role, active, must_change_password, last_login_at FROM users ORDER BY active DESC, display_name')
    .all();
  res.render('admin/users', { title: 'Benutzer', users });
});

router.get('/benutzer/neu', (req, res) => {
  res.render('admin/user-form', { title: 'Neuer Benutzer', u: { role: 'vorstand', active: 1 }, isNew: true });
});

router.post('/benutzer/neu', (req, res) => {
  const username = str(req.body.username, 40);
  const displayName = str(req.body.display_name, 100);
  const email = str(req.body.email, 200);
  const role = req.body.role;
  const form = { username, display_name: displayName, email, role, active: 1 };

  const error =
    !USERNAME_RE.test(username) ? 'Benutzername: 3–40 Zeichen, nur Buchstaben, Zahlen, Punkt, Binde- oder Unterstrich.'
    : !displayName ? 'Bitte gib einen Namen an.'
    : !ROLE_LABELS[role] ? 'Ungültige Rolle.'
    : db.prepare('SELECT 1 FROM users WHERE username = ?').get(username) ? 'Dieser Benutzername ist schon vergeben.'
    : null;
  if (error) {
    res.locals.flash = [{ type: 'error', message: error }];
    return res.status(400).render('admin/user-form', { title: 'Neuer Benutzer', u: form, isNew: true });
  }

  const password = randomPassword();
  db.prepare(
    `INSERT INTO users (username, display_name, email, password_hash, role, must_change_password)
     VALUES (?, ?, ?, ?, ?, 1)`
  ).run(username, displayName, email || null, bcrypt.hashSync(password, 12), role);
  flash(
    req,
    'success',
    `Benutzer «${username}» erstellt. Startpasswort: ${password} — bitte sicher weitergeben; es wird nur jetzt angezeigt. Beim ersten Login muss es geändert werden.`
  );
  res.redirect('/admin/benutzer');
});

function loadTarget(req, res) {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(req.params.id));
  if (!u) res.status(404).render('error', { title: 'Nicht gefunden', message: 'Benutzer nicht gefunden.' });
  return u;
}

router.get('/benutzer/:id', (req, res) => {
  const u = loadTarget(req, res);
  if (!u) return;
  res.render('admin/user-form', { title: `Benutzer: ${u.display_name}`, u, isNew: false });
});

router.post('/benutzer/:id', (req, res) => {
  const u = loadTarget(req, res);
  if (!u) return;
  const displayName = str(req.body.display_name, 100);
  const email = str(req.body.email, 200);
  const role = req.body.role;
  // Checkbox + Hidden-Feld: bei Haken kommen beide Werte ('0' und '1') an.
  const active = [].concat(req.body.active).includes('1') ? 1 : 0;

  let error = null;
  if (!displayName) error = 'Bitte gib einen Namen an.';
  else if (!ROLE_LABELS[role]) error = 'Ungültige Rolle.';
  else if (u.role === 'admin' && (role !== 'admin' || !active) && otherActiveAdmins(u.id) === 0)
    error = 'Es muss immer mindestens ein aktiver Admin bestehen bleiben.';
  if (error) {
    flash(req, 'error', error);
    return res.redirect(`/admin/benutzer/${u.id}`);
  }

  db.prepare('UPDATE users SET display_name = ?, email = ?, role = ?, active = ? WHERE id = ?').run(
    displayName, email || null, role, active, u.id
  );
  if (!active) db.prepare("DELETE FROM sessions WHERE json_extract(sess, '$.userId') = ?").run(u.id);
  flash(req, 'success', 'Benutzer gespeichert.');
  res.redirect('/admin/benutzer');
});

router.post('/benutzer/:id/passwort', (req, res) => {
  const u = loadTarget(req, res);
  if (!u) return;
  const password = randomPassword();
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?').run(bcrypt.hashSync(password, 12), u.id);
  db.prepare("DELETE FROM sessions WHERE json_extract(sess, '$.userId') = ?").run(u.id);
  flash(req, 'success', `Neues Startpasswort für «${u.username}»: ${password} — wird nur jetzt angezeigt.`);
  res.redirect('/admin/benutzer');
});

// ---------- Einstellungen ----------
router.get('/einstellungen', (req, res) => {
  res.render('admin/settings', {
    title: 'Einstellungen',
    s: {
      club_name: getSetting('club_name', 'Alumni Academic Gateway'),
      opening_balance: centsToInput(getSetting('opening_balance_cents', '0')),
      opening_balance_date: getSetting('opening_balance_date', ''),
      categories: getSetting('categories', 'Event, Material, Verpflegung, Raummiete, Werbung, Mitgliederbeiträge, Sponsoring, Spesen, Diverses'),
    },
  });
});

router.post('/einstellungen', (req, res) => {
  const clubName = str(req.body.club_name, 120) || 'Alumni Academic Gateway';
  const raw = str(req.body.opening_balance, 30);
  const negative = raw.startsWith('-');
  const cents = raw === '' || /^-?0+([.,]0+)?$/.test(raw) ? 0 : parseAmount(negative ? raw.slice(1) : raw);
  const date = str(req.body.opening_balance_date, 10);
  const categories = str(req.body.categories, 2000)
    .split(',').map((c) => c.trim()).filter(Boolean).join(', ');

  if (cents === null) {
    flash(req, 'error', 'Ungültiger Anfangsbestand (Beispiel: 1250.00).');
    return res.redirect('/admin/einstellungen');
  }
  if (date && !isIsoDate(date)) {
    flash(req, 'error', 'Ungültiges Datum.');
    return res.redirect('/admin/einstellungen');
  }
  setSetting('club_name', clubName);
  setSetting('opening_balance_cents', negative ? -cents : cents);
  setSetting('opening_balance_date', date);
  setSetting('categories', categories);
  flash(req, 'success', 'Einstellungen gespeichert.');
  res.redirect('/admin/einstellungen');
});

module.exports = router;
