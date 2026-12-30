'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { db } = require('../db');
const { flash, str, nextPath, loginUrl } = require('../helpers');
const { askLogin } = require('../middleware');
const { checkPassword, isBusy } = require('../passwords');
const { isLocked, countAttempt, uncountAttempt, clearAttempts } = require('../attempts');
const { passwordProblem, checkOwnPassword } = require('../password-rules');
const { ONLINE } = require('../online');
const Totp = require('../totp');
const Reset = require('../password-reset');
const { endSessions } = require('../session-store');
const { nameProblem } = require('../identity');

const router = express.Router();
router.use((req, res, next) => {
  res.locals.canReset = Reset.resetReady();
  res.locals.onServerComputer = !ONLINE && req.hostname === 'localhost'; // nur ein Hinweis, gibt keine Rechte
  next();
});

// Schutz gegen Passwort-Raten: max. Fehlversuche pro 15 Minuten, je IP+Benutzer und je IP über alle Benutzernamen.
// Die zweite Grenze ist höher, weil sich in der Schule viele Personen eine IP-Adresse teilen.
const MAX_ATTEMPTS = 8;
const MAX_ATTEMPTS_IP = 40;
const MAX_CODES = 6; // Code-App: pro Konto, egal von wo

// Damit ein unbekannter Benutzername gleich lange dauert wie ein falsches Passwort.
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', 12);

router.get('/login', (req, res) => {
  const next = nextPath(req.query.weiter);
  if (req.user) return res.redirect(next || '/mitgliederbereich');
  res.render('login', { title: 'Login', username: req.session.loginName || '', next });
});

router.post('/login', async (req, res, next) => {
  const username = str(req.body.username, 100);
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const ipKey = `ip|${req.ip}`;
  const key = `${req.ip}|${username.toLowerCase()}`;
  const target = nextPath(req.body.weiter);
  if (req.formExpired && req.user) return res.redirect(target || '/mitgliederbereich'); // in einem anderen Fenster schon angemeldet
  if (req.formExpired) {
    res.locals.flash = [{ type: 'error', message: 'Die Seite war zu lange offen. Bitte melde dich nochmals an.' }];
    return res.status(403).render('login', { title: 'Login', username, next: target });
  }

  if (isLocked(key, MAX_ATTEMPTS) || isLocked(ipKey, MAX_ATTEMPTS_IP)) {
    flash(req, 'error', 'Zu viele Fehlversuche. Bitte warte 15 Minuten.');
    return res.redirect(loginUrl(target));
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

  clearAttempts(key);
  uncountAttempt(ipKey);
  // Im Internet: Wer noch ein leicht zu erratendes Passwort hat, muss zuerst ein neues setzen
  if (ONLINE && !user.must_change_password && passwordProblem(password, user)) {
    db.prepare('UPDATE users SET must_change_password = 1 WHERE id = ?').run(user.id);
    user.must_change_password = 1;
  }
  if (user.totp_secret_enc) {
    // Passwort stimmt, es fehlt noch der Code aus der App
    return req.session.regenerate((err) => {
      if (err) return next(err);
      req.session.codeFor = { id: user.id, until: Date.now() + 5 * 60 * 1000, target, hash: user.password_hash.slice(-12) };
      res.redirect('/mitgliederbereich/login/code');
    });
  }
  finishLogin(req, res, next, user, target);
});

function finishLogin(req, res, next, user, target) {
  // Neue Session-ID gegen Session-Fixation
  req.session.regenerate((err) => {
    if (err) return next(err);
    req.session.userId = user.id;
    db.prepare("UPDATE users SET last_login_at = datetime('now') WHERE id = ?").run(user.id);
    if (user.must_change_password && target) req.session.afterPassword = target; // zuerst eigenes Passwort wählen
    res.redirect(user.must_change_password ? '/mitgliederbereich/konto' : target || '/mitgliederbereich');
  });
}

// ---------- Zweiter Schritt: Code aus der App ----------
/** Konto, das gerade auf den Code wartet, oder null. Ein Passwortwechsel inzwischen macht den ersten Schritt ungültig. */
function waitingForCode(req) {
  const w = req.session.codeFor;
  if (!w || w.until < Date.now()) return null;
  const user = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(w.id);
  return user && user.password_hash.slice(-12) === w.hash ? user : null;
}

router.get('/login/code', (req, res) => {
  if (req.user || !waitingForCode(req)) return res.redirect('/mitgliederbereich/login');
  res.render('login-code', { title: 'Code eingeben' });
});

router.post('/login/code', (req, res, next) => {
  const user = waitingForCode(req);
  if (req.user || !user) {
    flash(req, 'error', 'Die Anmeldung hat zu lange gedauert. Bitte beginne nochmals.');
    return res.redirect('/mitgliederbereich/login');
  }
  const key = `code|${user.id}`;
  const locked = isLocked(key, MAX_CODES);
  if (!locked) countAttempt(key);
  if (locked || !Totp.useCode(user.id, req.body.code)) {
    res.locals.flash = [{ type: 'error', message: locked ? 'Zu viele Fehlversuche. Bitte warte 15 Minuten.' : 'Der Code stimmt nicht. Warte auf den nächsten Code in der App und versuche es nochmals.' }];
    return res.status(401).render('login-code', { title: 'Code eingeben' });
  }
  clearAttempts(key);
  finishLogin(req, res, next, user, nextPath(req.session.codeFor.target));
});

// ---------- Passwort vergessen ----------
router.get('/passwort-vergessen', (req, res) => {
  if (req.user || !Reset.resetReady()) return res.redirect('/mitgliederbereich/login');
  res.render('password-forgot', { title: 'Passwort vergessen', sent: false });
});

router.post('/passwort-vergessen', (req, res) => {
  if (req.user || !Reset.resetReady()) return res.redirect('/mitgliederbereich/login');
  const name = str(req.body.name, 200);
  const key = `vergessen|${req.ip}`;
  if (isLocked(key, 10)) {
    res.locals.flash = [{ type: 'error', message: 'Zu viele Versuche. Bitte warte 15 Minuten.' }];
    return res.status(429).render('password-forgot', { title: 'Passwort vergessen', sent: false });
  }
  countAttempt(key);
  // Nicht auf den Versand warten und immer dasselbe antworten: Sonst liesse sich herausfinden, wer ein Konto hat
  if (name) Reset.requestReset(name).catch((err) => console.error(`[E-Mail] Link für neues Passwort fehlgeschlagen: ${err.code || err.name}`));
  res.render('password-forgot', { title: 'Passwort vergessen', sent: true });
});

const LINK_OVER = 'Dieser Link gilt nicht mehr. Bitte verlange einen neuen.';
router.get('/passwort-neu', (req, res) => {
  const token = str(req.query.schluessel, 100);
  const user = Reset.accountForToken(token); // gilt auch, wenn man auf diesem Gerät noch angemeldet ist
  if (!user) { flash(req, 'error', LINK_OVER); return res.redirect(req.user ? '/mitgliederbereich/konto' : '/mitgliederbereich/login'); }
  res.set('Referrer-Policy', 'no-referrer').render('password-new', { title: 'Neues Passwort', token, username: user.username });
});

router.post('/passwort-neu', async (req, res, next) => {
  const token = str(req.body.schluessel, 100);
  const user = Reset.accountForToken(token);
  if (!user) { flash(req, 'error', LINK_OVER); return res.redirect('/mitgliederbereich/login'); }
  const { password, password2 } = req.body;
  const problem = passwordProblem(password, user) || (password !== password2 ? 'Die beiden neuen Passwörter stimmen nicht überein.' : null);
  if (problem) {
    res.locals.flash = [{ type: 'error', message: problem }];
    return res.status(400).render('password-new', { title: 'Neues Passwort', token, username: user.username });
  }
  const hash = await bcrypt.hash(password, 12);
  if (!Reset.consumeToken(token)) { flash(req, 'error', LINK_OVER); return res.redirect('/mitgliederbereich/login'); }
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(hash, user.id);
  endSessions(user.id);
  clearAttempts(`${req.ip}|${user.username.toLowerCase()}`); // nach vielen Fehlversuchen sonst noch 15 Minuten gesperrt
  // Neue Sitzung: Die bisherige könnte noch zu einem angemeldeten Konto gehören
  req.session.regenerate((err) => {
    if (err) return next(err);
    req.session.loginName = user.username; // steht beim Login schon im Feld
    flash(req, 'success', 'Dein neues Passwort ist gespeichert. Du kannst dich jetzt anmelden.');
    res.redirect('/mitgliederbereich/login');
  });
});

router.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('aag.sid');
    res.redirect('/mitgliederbereich/login');
  });
});

// ---------- «Ansicht als …» beenden (gestartet wird sie unter Admin → Benutzer) ----------
router.post('/ansicht/beenden', (req, res) => {
  if (!req.impersonator) return res.redirect('/mitgliederbereich');
  req.session.userId = req.impersonator.id;
  delete req.session.impersonatorId;
  delete req.session.csrf; // Formulare in noch offenen Fenstern gehören zum anderen Konto und gelten nicht mehr
  res.redirect('/mitgliederbereich/admin/benutzer');
});

// ---------- Eigenes Konto ----------
function requireUser(req, res, next) {
  if (!req.user) return askLogin(req, res);
  next();
}

router.get('/konto', requireUser, (req, res) => {
  const setup = req.session.totpSetup;
  res.render('account', {
    title: 'Mein Konto', hasTotp: Totp.hasTotp(req.user.id),
    setup: setup ? { secret: setup.match(/.{1,4}/g).join(' '), link: Totp.setupLink(setup, req.user.username) } : null,
  });
});

// ---------- Code-App ein- und ausschalten ----------
router.post('/konto/code-app', requireUser, async (req, res) => {
  const back = '/mitgliederbereich/konto#code-app';
  if (req.impersonator || req.user.must_change_password) return res.redirect(back);
  const action = String(req.body.aktion);
  if (action === 'bestaetigen' && req.session.totpSetup) {
    const counter = Totp.matchCode(req.session.totpSetup, req.body.code);
    if (counter === null) flash(req, 'error', 'Der Code stimmt nicht. Prüfe, ob die Uhrzeit am Handy stimmt, und versuche es nochmals.');
    else {
      Totp.enableTotp(req.user.id, req.session.totpSetup, counter);
      delete req.session.totpSetup;
      endSessions(req.user.id, req.sessionID);
      flash(req, 'success', 'Eingeschaltet. Beim nächsten Login fragt die Website nach dem Code aus der App.');
    }
    return res.redirect(back);
  }
  if (action === 'abbrechen') { delete req.session.totpSetup; return res.redirect(back); }
  const check = await checkOwnPassword(req.user, req.body.current);
  if (!check.ok) flash(req, 'error', check.message);
  else if (action === 'aus') { Totp.disableTotp(req.user.id); flash(req, 'success', 'Der zweite Schritt ist ausgeschaltet.'); }
  else if (!Totp.hasTotp(req.user.id)) req.session.totpSetup = Totp.newSecret();
  res.redirect(back);
});

router.post('/konto/profil', requireUser, async (req, res) => {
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
  // An diese E-Mail geht der Link für ein neues Passwort: Ändern darf sie nur, wer das Passwort kennt
  if (Reset.resetReady() && !req.impersonator && email !== (req.user.email || '')) {
    const check = await checkOwnPassword(req.user, req.body.current);
    if (!check.ok) {
      flash(req, 'error', check.wrong ? 'Um die E-Mail zu ändern, gib bitte dein richtiges Passwort ein.' : check.message);
      return res.redirect('/mitgliederbereich/konto');
    }
  }
  db.prepare('UPDATE users SET display_name = ?, email = ? WHERE id = ?').run(displayName, email || null, req.user.id);
  flash(req, 'success', 'Profil gespeichert.');
  res.redirect('/mitgliederbereich/konto');
});

router.post('/konto/passwort', requireUser, async (req, res) => {
  const { current, password, password2 } = req.body;
  const check = await checkOwnPassword(req.user, current);
  if (!check.ok) {
    flash(req, 'error', check.wrong ? 'Das aktuelle Passwort ist falsch.' : check.message);
    return res.redirect('/mitgliederbereich/konto');
  }
  const problem = passwordProblem(password, req.user);
  if (problem) {
    flash(req, 'error', problem);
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
    await bcrypt.hash(password, 12),
    req.user.id
  );
  endSessions(req.user.id, req.sessionID); // überall sonst abmelden
  flash(req, 'success', 'Passwort geändert.');
  const target = nextPath(req.session.afterPassword);
  delete req.session.afterPassword;
  res.redirect(target || '/mitgliederbereich');
});

module.exports = router;
