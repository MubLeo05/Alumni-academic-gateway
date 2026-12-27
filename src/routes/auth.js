'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { db } = require('../db');
const { flash, str } = require('../helpers');
const { isTestPhase } = require('../testphase');
const { checkPassword, isBusy } = require('../passwords');
const { endSessions } = require('../session-store');
const { nameProblem } = require('../identity');

const router = express.Router();

// Schutz gegen Passwort-Raten: max. Fehlversuche pro 15 Minuten, je IP+Benutzer und je IP über alle Benutzernamen.
// Die zweite Grenze ist höher, weil sich in der Schule viele Personen eine IP-Adresse teilen.
const attempts = new Map();
const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 8;
const MAX_ATTEMPTS_IP = 40;

const expired = (a) => Date.now() - a.first > WINDOW_MS;
function isLocked(key, max) {
  const a = attempts.get(key);
  return !!a && !expired(a) && a.count >= max;
}
function countAttempt(key) {
  const a = attempts.get(key);
  if (!a || expired(a)) attempts.set(key, { first: Date.now(), count: 1 });
  else a.count++;
}
function uncountAttempt(key) {
  const a = attempts.get(key);
  if (a && a.count > 0) a.count--;
}
setInterval(() => attempts.forEach((a, key) => { if (expired(a)) attempts.delete(key); }), WINDOW_MS).unref();

// Damit ein unbekannter Benutzername gleich lange dauert wie ein falsches Passwort.
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', 12);

// Nach dem Login zurück zur Event-Anmeldung. Nur diese Adressen sind erlaubt (keine fremden Websites).
const nextPath = (v) => (typeof v === 'string' && /^\/anlaesse\/\d{1,9}\/anmelden$/.test(v) ? v : '');

router.get('/login', (req, res) => {
  const next = nextPath(req.query.weiter);
  if (req.user) return res.redirect(next || '/mitgliederbereich');
  res.render('login', { title: 'Login', username: '', next });
});

router.post('/login', async (req, res, next) => {
  const username = str(req.body.username, 100);
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const ipKey = `ip|${req.ip}`;
  const key = `${req.ip}|${username.toLowerCase()}`;
  const target = nextPath(req.body.weiter);

  if (isLocked(key, MAX_ATTEMPTS) || isLocked(ipKey, MAX_ATTEMPTS_IP)) {
    flash(req, 'error', 'Zu viele Fehlversuche. Bitte warte 15 Minuten.');
    return res.redirect(target ? `/mitgliederbereich/login?weiter=${encodeURIComponent(target)}` : '/mitgliederbereich/login');
  }

  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (isBusy()) {
    res.locals.flash = [{ type: 'error', message: 'Gerade melden sich sehr viele Personen an. Bitte versuche es in ein paar Sekunden nochmals.' }];
    return res.status(503).render('login', { title: 'Login', username, next: target });
  }
  // Schon vor der Prüfung zählen: Sonst könnte man mit vielen gleichzeitigen Versuchen die Sperre umgehen
  countAttempt(key);
  countAttempt(ipKey);
  const ok = await checkPassword(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !ok || !user.active) {
    res.locals.flash = [{ type: 'error', message: 'Benutzername oder Passwort ist falsch.' }];
    return res.status(401).render('login', { title: 'Login', username, next: target });
  }

  attempts.delete(key);
  uncountAttempt(ipKey);
  // Neue Session-ID gegen Session-Fixation
  req.session.regenerate((err) => {
    if (err) return next(err);
    req.session.userId = user.id;
    db.prepare("UPDATE users SET last_login_at = datetime('now') WHERE id = ?").run(user.id);
    if (user.must_change_password && target) req.session.afterPassword = target; // zuerst eigenes Passwort wählen
    res.redirect(user.must_change_password ? '/mitgliederbereich/konto' : target || '/mitgliederbereich');
  });
});

router.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('aag.sid');
    res.redirect('/mitgliederbereich/login');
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
  flash(req, 'info', isTestPhase()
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
  if (!req.user) return res.redirect('/mitgliederbereich/login');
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
    return res.redirect('/mitgliederbereich/konto');
  }
  const problem = nameProblem(displayName, req.user);
  if (problem) {
    flash(req, 'error', problem);
    return res.redirect('/mitgliederbereich/konto');
  }
  db.prepare('UPDATE users SET display_name = ?, email = ? WHERE id = ?').run(displayName, email || null, req.user.id);
  flash(req, 'success', 'Profil gespeichert.');
  res.redirect('/mitgliederbereich/konto');
});

router.post('/konto/passwort', requireUser, (req, res) => {
  const { current, password, password2 } = req.body;
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  if (typeof current !== 'string' || !bcrypt.compareSync(current, row.password_hash)) {
    flash(req, 'error', 'Das aktuelle Passwort ist falsch.');
    return res.redirect('/mitgliederbereich/konto');
  }
  if (typeof password !== 'string' || password.length < 10) {
    flash(req, 'error', 'Das neue Passwort muss mindestens 10 Zeichen lang sein.');
    return res.redirect('/mitgliederbereich/konto');
  }
  if (password !== password2) {
    flash(req, 'error', 'Die beiden neuen Passwörter stimmen nicht überein.');
    return res.redirect('/mitgliederbereich/konto');
  }
  if (password === current) {
    flash(req, 'error', 'Das neue Passwort muss sich vom alten unterscheiden.');
    return res.redirect('/mitgliederbereich/konto');
  }
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(
    bcrypt.hashSync(password, 12),
    req.user.id
  );
  endSessions(req.user.id, req.sessionID); // überall sonst abmelden
  flash(req, 'success', 'Passwort geändert.');
  const target = nextPath(req.session.afterPassword);
  delete req.session.afterPassword;
  res.redirect(target || '/mitgliederbereich');
});

module.exports = router;
