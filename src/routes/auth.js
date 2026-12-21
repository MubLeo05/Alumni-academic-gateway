'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { db, getSetting } = require('../db');
const { flash, str } = require('../helpers');

const router = express.Router();

// Einfacher Schutz gegen Passwort-Raten: max. 8 Fehlversuche pro 15 Minuten je IP+Benutzer.
const attempts = new Map();
const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 8;

function attemptKey(req, username) {
  return `${req.ip}|${username.toLowerCase()}`;
}
function isLocked(key) {
  const a = attempts.get(key);
  if (!a) return false;
  if (Date.now() - a.first > WINDOW_MS) {
    attempts.delete(key);
    return false;
  }
  return a.count >= MAX_ATTEMPTS;
}
function recordFailure(key) {
  const a = attempts.get(key);
  if (!a || Date.now() - a.first > WINDOW_MS) attempts.set(key, { first: Date.now(), count: 1 });
  else a.count++;
}

// Damit ein unbekannter Benutzername gleich lange dauert wie ein falsches Passwort.
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', 12);

// Nach dem Login zurück zur Event-Anmeldung. Nur diese Adressen sind erlaubt (keine fremden Websites).
const nextPath = (v) => (typeof v === 'string' && /^\/anlaesse\/\d{1,9}\/anmelden$/.test(v) ? v : '');

router.get('/login', (req, res) => {
  const next = nextPath(req.query.weiter);
  if (req.user) return res.redirect(next || '/mitgliederbereich');
  res.render('login', { title: 'Login', username: '', next });
});

router.post('/login', (req, res, next) => {
  const username = str(req.body.username, 100);
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const key = attemptKey(req, username);
  const target = nextPath(req.body.weiter);

  if (isLocked(key)) {
    flash(req, 'error', 'Zu viele Fehlversuche. Bitte warte 15 Minuten.');
    return res.redirect(target ? `/login?weiter=${encodeURIComponent(target)}` : '/login');
  }

  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  const ok = bcrypt.compareSync(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !ok || !user.active) {
    recordFailure(key);
    res.locals.flash = [{ type: 'error', message: 'Benutzername oder Passwort ist falsch.' }];
    return res.status(401).render('login', { title: 'Login', username, next: target });
  }

  attempts.delete(key);
  // Neue Session-ID gegen Session-Fixation
  req.session.regenerate((err) => {
    if (err) return next(err);
    req.session.userId = user.id;
    db.prepare("UPDATE users SET last_login_at = datetime('now') WHERE id = ?").run(user.id);
    if (user.must_change_password && target) req.session.afterPassword = target; // zuerst eigenes Passwort wählen
    res.redirect(user.must_change_password ? '/konto' : target || '/mitgliederbereich');
  });
});

router.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('aag.sid');
    res.redirect('/login');
  });
});

// ---------- «Ansicht als …» (nur Admin) ----------
router.post('/ansicht', (req, res) => {
  const admin = req.impersonator || req.user;
  if (!admin || admin.role !== 'admin') return res.redirect('/mitgliederbereich');
  const targetId = Number(req.body.user_id);
  if (!targetId || targetId === admin.id) {
    // Zurück zum eigenen Konto
    req.session.userId = admin.id;
    delete req.session.impersonatorId;
    return res.redirect('/mitgliederbereich');
  }
  const target = db.prepare('SELECT id, display_name, active FROM users WHERE id = ?').get(targetId);
  if (!target || !target.active) {
    flash(req, 'error', 'Dieses Konto gibt es nicht oder es ist deaktiviert.');
    return res.redirect('/mitgliederbereich');
  }
  req.session.impersonatorId = admin.id;
  req.session.userId = target.id;
  delete req.session.vaultUntil; // Passwort-Speicher beim Wechsel immer sperren
  console.log(`[Ansicht] ${admin.username} sieht die Seite als «${target.display_name}» (${new Date().toISOString()})`);
  const testPhase = getSetting('test_phase', '0') === '1';
  flash(req, 'info', testPhase
    ? `Testphase: Du arbeitest jetzt als ${target.display_name}. Alles, was du änderst, wird in ihrem/seinem Namen gespeichert.`
    : `Du siehst die Seite jetzt so wie ${target.display_name}. Ändern kannst du in diesem Modus nichts.`);
  res.redirect('/mitgliederbereich');
});

router.post('/ansicht/beenden', (req, res) => {
  if (req.impersonator) {
    req.session.userId = req.impersonator.id;
    delete req.session.impersonatorId;
  }
  res.redirect('/mitgliederbereich');
});

// ---------- Eigenes Konto ----------
function requireUser(req, res, next) {
  if (!req.user) return res.redirect('/login');
  next();
}

router.get('/konto', requireUser, (req, res) => {
  res.render('account', { title: 'Mein Konto' });
});

router.post('/konto/profil', requireUser, (req, res) => {
  const displayName = str(req.body.display_name, 100);
  const email = str(req.body.email, 200);
  if (!displayName) {
    flash(req, 'error', 'Bitte gib einen Namen an.');
    return res.redirect('/konto');
  }
  db.prepare('UPDATE users SET display_name = ?, email = ? WHERE id = ?').run(displayName, email || null, req.user.id);
  flash(req, 'success', 'Profil gespeichert.');
  res.redirect('/konto');
});

router.post('/konto/passwort', requireUser, (req, res) => {
  const { current, password, password2 } = req.body;
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  if (typeof current !== 'string' || !bcrypt.compareSync(current, row.password_hash)) {
    flash(req, 'error', 'Das aktuelle Passwort ist falsch.');
    return res.redirect('/konto');
  }
  if (typeof password !== 'string' || password.length < 10) {
    flash(req, 'error', 'Das neue Passwort muss mindestens 10 Zeichen lang sein.');
    return res.redirect('/konto');
  }
  if (password !== password2) {
    flash(req, 'error', 'Die beiden neuen Passwörter stimmen nicht überein.');
    return res.redirect('/konto');
  }
  if (password === current) {
    flash(req, 'error', 'Das neue Passwort muss sich vom alten unterscheiden.');
    return res.redirect('/konto');
  }
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(
    bcrypt.hashSync(password, 12),
    req.user.id
  );
  // Alle anderen Sessions dieses Benutzers abmelden
  const sessions = db.prepare('SELECT sid, sess FROM sessions').all();
  for (const s of sessions) {
    if (s.sid === req.sessionID) continue;
    try {
      if (JSON.parse(s.sess).userId === req.user.id) db.prepare('DELETE FROM sessions WHERE sid = ?').run(s.sid);
    } catch { /* ignorieren */ }
  }
  flash(req, 'success', 'Passwort geändert.');
  const target = nextPath(req.session.afterPassword);
  delete req.session.afterPassword;
  res.redirect(target || '/mitgliederbereich');
});

module.exports = router;
