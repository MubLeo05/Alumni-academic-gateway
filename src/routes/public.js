'use strict';
// Öffentliche Vereinswebsite: für alle sichtbar, ohne Login.
const crypto = require('node:crypto');
const express = require('express');
const { db, tx } = require('../db');
const { questionsFor, readAnswers, saveAnswers } = require('../questions');
const { profileOf, rememberEmail, registrationsFor } = require('../identity');
const { siteContent, parsePillars, homePillars, parseSections } = require('../site');
const { heroPhoto, galleryPhotos, eventPhotos, teaserPhoto, sendPhoto } = require('../photos');
const { POSITIONS, positionsOf } = require('../permissions');
const { STATIC_HEADER } = require('../pages');
const { PUBLIC_URL } = require('../online');
const { flash, str, today, fmtCHF } = require('../helpers');

const router = express.Router();

// Allgemeine Daten für alle öffentlichen Seiten
router.use((req, res, next) => {
  res.locals.site = siteContent();
  // Fassung für GitHub Pages: ohne Formulare und Login (siehe src/pages.js)
  const published = req.get(STATIC_HEADER);
  res.locals.staticSite = !!published;
  // Vorschau beim Teilen (WhatsApp, Instagram): Dafür braucht es ganze Adressen, auf der Kopie die von GitHub Pages
  const own = PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
  res.locals.ownUrl = own;
  const base = published ? (/^https:\/\/[\w.-]+(\/[\w.-]+)*$/.exec(published) || [''])[0] : own;
  const hero = heroPhoto();
  res.locals.shareUrl = (image) => (base ? `${base}${image ? `/fotos/${image.filename}` : '/static/logo-512.png'}` : '');
  res.locals.shareImage = hero;
  res.locals.summary = res.locals.site.hero_text;
  next();
});

/** Anfang eines Textes auf einer Zeile, für Suchmaschinen und die Vorschau beim Teilen. */
function excerpt(text, max = 160) {
  const line = String(text || '').replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max).replace(/\s+\S*$/, '')} …` : line;
}

/** Bestätigung nach dem Absenden: Nur wer die Nummer aus der eigenen Sitzung hat, sieht «Danke», auch nach dem Neuladen. */
function thank(req, res, page, data = {}) {
  const id = crypto.randomBytes(8).toString('hex');
  req.session.receipts = [...(req.session.receipts || []), { id, page, ...data }].slice(-5);
  res.redirect(`${page}?danke=${id}`);
}
const thanks = (req, page) => (req.session.receipts || []).find((r) => r.id === req.query.danke && r.page === page) || null;

const EVENT_COLS = 'id, name, date, location, public_text, fee_cents, signup_open, signup_until, closed_at, recap_text, recap_published, share_with_school';

// Ein veröffentlichter Rückblick zählt schon am Tag des Anlasses als «vergangen».
function publicEvents(upcoming, limit) {
  return db
    .prepare(
      `SELECT ${EVENT_COLS} FROM events WHERE ${upcoming
        ? 'is_public = 1 AND date >= :t AND NOT (recap_published = 1 AND date = :t)'
        : '(is_public = 1 AND date < :t) OR (recap_published = 1 AND date <= :t)'}
       ORDER BY date ${upcoming ? 'ASC' : 'DESC'} LIMIT :limit`
    )
    .all({ t: today(), limit })
    .map((ev) => ({
      ...ev,
      canSignUp: signupOpen(ev),
      signupExpired: !!ev.signup_open && ev.date >= today() && deadlinePassed(ev),
      teaser: teaserPhoto(ev.id),
      cover: !upcoming && ev.recap_published ? eventPhotos(ev.id)[0] || null : null,
    }));
}

/** Anmeldung möglich: eingeschaltet, Frist nicht abgelaufen, Event nicht vorbei und nicht abgeschlossen. */
function signupOpen(ev) {
  return !!ev.signup_open && !ev.closed_at && ev.date >= today() && !deadlinePassed(ev);
}

/** Die Anmeldefrist gilt bis und mit dem angegebenen Tag. */
function deadlinePassed(ev) {
  return !!ev.signup_until && ev.signup_until < today();
}

function currentFee() {
  return db.prepare('SELECT label, amount_cents FROM fee_periods ORDER BY created_at DESC, id DESC LIMIT 1').get() || null;
}

function board() {
  const users = db.prepare("SELECT display_name, position, photo, degree, degree_year, occupation FROM users WHERE active = 1 AND account_type = 'vorstand' AND position IS NOT NULL").all();
  // Eine Karte pro Person, auch bei mehreren Ämtern
  const people = new Map();
  for (const key of Object.keys(POSITIONS)) {
    const u = users.find((x) => positionsOf(x).includes(key));
    if (!u) continue;
    if (!people.has(u)) people.set(u, { name: u.display_name, photo: u.photo, degree: [u.degree, u.degree_year].filter(Boolean).join(' '), occupation: u.occupation, labels: [] });
    people.get(u).labels.push(POSITIONS[key]);
  }
  return [...people.values()].map((p) => ({ ...p, label: p.labels.join(', ') }));
}

router.get('/', (req, res) => {
  res.render('public/home', { title: 'Startseite', page: 'home', events: publicEvents(true, 3), hero: heroPhoto(), photos: galleryPhotos(), pillars: homePillars(res.locals.site) });
});

router.get('/verein', (req, res) => {
  const site = res.locals.site;
  res.render('public/verein', { title: 'Verein', page: 'verein', summary: excerpt(site.about_text), facts: parsePillars(site.facts, 10), board: site.show_board ? board() : [], photos: galleryPhotos() });
});

// Alle allgemeinen Fotos auf einer eigenen Seite, «Verein» zeigt nur wenige davon
router.get('/verein/fotos', (req, res) => {
  const photos = galleryPhotos();
  if (!photos.length) return res.redirect('/verein');
  res.render('public/fotos', { title: 'Fotos', page: 'verein', summary: 'Fotos von unseren Anlässen.', shareImage: photos[0], rows: photoRows(photos) });
});

router.get('/fotos/:name', sendPhoto);

/** Vergangene Anlässe: solche mit Rückblick als Beitrag, die anderen als einfache Karte. */
const splitPast = (list) => ({ posts: list.filter((e) => e.recap_published), past: list.filter((e) => !e.recap_published) });

router.get('/anlaesse', (req, res) => {
  res.render('public/anlaesse', {
    title: 'Anlässe', page: 'anlaesse', upcoming: publicEvents(true, 50), ...splitPast(publicEvents(false, 40)),
  });
});

/** Teilt Fotos in Reihen zu zwei oder drei auf, damit nie eines allein übrig bleibt. */
function photoRows(photos) {
  const sizes = photos.length === 1 ? [1] : Array(Math.floor(photos.length / 3)).fill(3);
  if (photos.length % 3 === 2) sizes.unshift(2);
  if (photos.length > 1 && photos.length % 3 === 1) sizes.splice(0, 1, 2, 2);
  let from = 0;
  return sizes.map((n) => photos.slice(from, (from += n)));
}

/** Aufbau eines Rückblicks: Titelbild, zwei Fotos neben dem Text, der Rest darunter in Reihen. */
function recapLayout(ev) {
  const [cover = null, ...rest] = eventPhotos(ev.id);
  const paragraphs = (ev.recap_text || '').replace(/\r/g, '').split(/\n\s*\n/).map((t) => t.trim()).filter(Boolean);
  const prints = paragraphs.length ? rest.splice(0, 2) : [];
  return { cover, paragraphs, prints, rows: photoRows(rest), hasLead: paragraphs.length > 1 && paragraphs[0].length <= 220 };
}

// Rückblick auf einen Anlass. Der Vorstand sieht ihn schon vor der Veröffentlichung als Vorschau.
router.get('/anlaesse/:id', (req, res) => {
  const ev = db.prepare(`SELECT ${EVENT_COLS} FROM events WHERE id = ? AND date <= ?`).get(Number(req.params.id), today());
  const isBoard = req.user && req.user.account_type === 'vorstand';
  if (!ev || !(ev.recap_published || isBoard)) return res.redirect('/anlaesse');
  const layout = recapLayout(ev);
  res.render('public/rueckblick', {
    title: ev.name, page: 'anlaesse', ev, preview: !ev.recap_published, ...layout,
    summary: excerpt(ev.recap_text) || res.locals.summary, shareImage: layout.cover || res.locals.shareImage,
  });
});

router.get('/kontakt', (req, res) => {
  res.render('public/kontakt', { title: 'Kontakt', page: 'kontakt', f: {}, sent: !!thanks(req, '/kontakt') });
});

router.post('/kontakt', (req, res) => {
  const f = {
    name: str(req.body.name, 150), email: str(req.body.email, 200),
    subject: str(req.body.subject, 150).replace(/[\r\n]+/g, ' '), message: str(req.body.message, 4000),
  };
  let error = null;
  if (!str(req.body.website, 200)) { // Lockvogel-Feld ausgefüllt: so tun, als ob, aber nichts speichern
    if (req.formExpired) error = req.formExpired;
    else if (!f.name) error = 'Bitte gib deinen Namen an.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) error = 'Bitte gib eine gültige E-Mail-Adresse an.';
    else if (!f.message) error = 'Bitte schreib eine Nachricht.';
    else if (tooMany('contact:' + req.ip, MAX_MESSAGES_PER_HOUR)) error = 'Es kamen gerade sehr viele Nachrichten. Bitte versuche es später nochmals.';
    if (error) {
      res.locals.flash = [{ type: 'error', message: error }];
      return res.status(req.formExpired ? 403 : 400).render('public/kontakt', { title: 'Kontakt', page: 'kontakt', f, sent: false });
    }
    recent.get('contact:' + req.ip).push(Date.now());
    db.prepare('INSERT INTO messages (name, email, subject, message) VALUES (?, ?, ?, ?)').run(f.name, f.email, f.subject || null, f.message);
  }
  thank(req, res, '/kontakt');
});

router.get('/impressum', (req, res) => {
  res.render('public/impressum', { title: 'Impressum', page: 'impressum' });
});

// Für Suchmaschinen: Der Mitgliederbereich ist über «noindex» ausgeschlossen (src/server.js)
router.get('/robots.txt', (req, res) => {
  res.type('text').send(`User-agent: *\nAllow: /\n\nSitemap: ${res.locals.ownUrl}/sitemap.xml\n`);
});
router.get('/sitemap.xml', (req, res) => {
  const pages = ['/', '/verein', ...(galleryPhotos().length ? ['/verein/fotos'] : []), '/anlaesse', '/mitglied-werden', '/kontakt', '/impressum', '/datenschutz',
    ...publicEvents(true, 50).filter((e) => e.canSignUp).map((e) => `/anlaesse/${e.id}/anmelden`),
    ...publicEvents(false, 40).filter((e) => e.recap_published).map((e) => `/anlaesse/${e.id}`)];
  const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${
    pages.map((p) => `  <url><loc>${escape(res.locals.ownUrl + p)}</loc></url>`).join('\n')}\n</urlset>\n`);
});

router.get('/datenschutz', (req, res) => {
  res.render('public/datenschutz', { title: 'Datenschutz', page: 'datenschutz', sections: parseSections(res.locals.site.privacy_text) });
});

// ---------- Verbindliche Anmeldung zu einem Anlass ----------
// Grenzen pro IP-Adresse. Eher hoch, weil sich in der Schule viele Personen eine IP-Adresse teilen.
const MAX_SIGNUPS_PER_HOUR = 60;

/** Gross- und Kleinschreibung sowie mehrfache Leerzeichen spielen keine Rolle. */
function isRegistered(eventId, name, email) {
  const same = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  return db.prepare('SELECT name, email FROM guests WHERE event_id = ?').all(eventId).some((g) => same(g.name) === same(name) && same(g.email) === same(email));
}

function loadPublicEvent(req, res) {
  const ev = db.prepare(
    `SELECT id, name, date, location, public_text, fee_cents, signup_open, signup_until, closed_at, share_with_school
     FROM events WHERE id = ? AND is_public = 1`
  ).get(Number(req.params.id));
  if (!ev) res.redirect('/anlaesse');
  return ev;
}

/** Eingeloggte Personen melden sich mit ihrem Konto an – ausser sie wählen «jemand anderen anmelden». */
function signupIdentity(req, ev, asGuest) {
  if (!req.user) return { me: null, already: null, maybe: null };
  const { mine, maybe } = registrationsFor(req.user, ev.id);
  return { me: asGuest ? null : profileOf(req.user), already: mine[0] || null, maybe: maybe[0] || null };
}

router.get('/anlaesse/:id/anmelden', (req, res) => {
  const ev = loadPublicEvent(req, res);
  if (!ev) return;
  const teaser = teaserPhoto(ev.id);
  res.render('public/anmelden', {
    title: `Anmeldung ${ev.name}`, page: 'anlaesse', ev, f: {}, open: signupOpen(ev),
    summary: excerpt(ev.public_text) || res.locals.summary, shareImage: teaser || res.locals.shareImage,
    expired: !!ev.signup_open && deadlinePassed(ev),
    questions: questionsFor(ev.id), answers: {}, teaser, ...signupIdentity(req, ev, req.query.als === 'gast'),
    sent: thanks(req, `/anlaesse/${ev.id}/anmelden`),
  });
});

router.post('/anlaesse/:id/anmelden', (req, res) => {
  const ev = loadPublicEvent(req, res);
  if (!ev) return;
  const back = `/anlaesse/${ev.id}/anmelden`;
  if (!signupOpen(ev)) return res.redirect(back);
  const f = {
    first_name: str(req.body.first_name, 90), last_name: str(req.body.last_name, 90), email: str(req.body.email, 200),
  };
  // Mit Login: Name kommt aus dem Konto, nicht aus dem Formular
  const who = signupIdentity(req, ev, req.body.als !== 'mitglied');
  if (req.body.als === 'mitglied' && !who.me) return res.redirect(`/mitgliederbereich/login?weiter=${encodeURIComponent(back)}`);
  if (who.me && (who.already || who.maybe)) return res.redirect(back);
  const questions = questionsFor(ev.id);
  const { answers, error: answerError } = readAnswers(questions, req.body);
  // Teilnehmerliste an die Schule nur, wenn der Hinweis im Formular stand und nicht widersprochen wurde (Art. 34 Abs. 4)
  f.no_school = req.body.no_school === '1';
  const schoolOk = ev.share_with_school && req.body.school_notice === '1' ? (f.no_school ? 0 : 1) : null;
  const done = { committed_cents: ev.fee_cents };
  if (str(req.body.website, 200)) { // Lockvogel-Feld: nichts speichern
    return thank(req, res, back, done);
  }
  const feeOk = Number(req.body.fee_cents) === ev.fee_cents;
  f.commit = feeOk && req.body.commit === '1'; // Bei geändertem Beitrag muss neu zugesagt werden
  let error = null;
  if (req.formExpired) error = req.formExpired;
  else if (!who.me && (!f.first_name || !f.last_name)) error = 'Bitte gib deinen Vor- und Nachnamen an.';
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) error = 'Bitte gib eine gültige E-Mail-Adresse an.';
  else if (answerError) error = answerError;
  // Zugesagt wird genau der Betrag, der auf der Seite stand
  else if (!feeOk) error = `Der Teilnahmebeitrag wurde inzwischen geändert${ev.fee_cents ? ` und beträgt jetzt ${fmtCHF(ev.fee_cents)}` : ''}. Bitte bestätige deine Anmeldung nochmals.`;
  else if (req.body.commit !== '1') error = 'Bitte bestätige, dass du dich verbindlich anmeldest.';
  else if (!who.me && isRegistered(ev.id, `${f.first_name} ${f.last_name}`, f.email)) error = 'Mit diesem Namen und dieser E-Mail gibt es schon eine Anmeldung für diesen Anlass. Möchtest du etwas ändern, schreib uns über die Seite «Kontakt».';
  else if (tooMany('event:' + req.ip, MAX_SIGNUPS_PER_HOUR)) error = 'Es kamen gerade sehr viele Anmeldungen. Bitte versuche es später nochmals.';
  if (error) {
    res.locals.flash = [{ type: 'error', message: error }];
    return res.status(req.formExpired ? 403 : 400).render('public/anmelden', { title: `Anmeldung ${ev.name}`, page: 'anlaesse', ev, f, open: true, expired: false, sent: null, questions, answers, teaser: teaserPhoto(ev.id), ...who });
  }
  recent.get('event:' + req.ip).push(Date.now());
  tx(() => {
    const info = db.prepare("INSERT INTO guests (event_id, name, email, committed_at, committed_cents, school_ok, user_id) VALUES (?, ?, ?, datetime('now'), ?, ?, ?)")
      .run(ev.id, who.me ? who.me.name : `${f.first_name} ${f.last_name}`, f.email, ev.fee_cents, schoolOk, who.me ? req.user.id : null);
    saveAnswers(info.lastInsertRowid, answers);
    if (who.me) rememberEmail(req.user, f.email);
  });
  thank(req, res, back, done);
});

// ---------- Mitglied werden ----------
// Schutz gegen Spam: unsichtbares Lockvogel-Feld und eine Grenze pro Stunde und IP-Adresse
const MAX_APPLICATIONS_PER_HOUR = 60;
const MAX_MESSAGES_PER_HOUR = 30;
const recent = new Map();
// Adressen nach einer Stunde vergessen
setInterval(() => recent.forEach((list, key) => { if (!list.some((t) => Date.now() - t < 60 * 60 * 1000)) recent.delete(key); }), 10 * 60 * 1000).unref();
function tooMany(ip, max) {
  const now = Date.now();
  const list = (recent.get(ip) || []).filter((t) => now - t < 60 * 60 * 1000);
  recent.set(ip, list);
  return list.length >= max;
}

router.get('/mitglied-werden', (req, res) => {
  res.render('public/mitglied', { title: 'Mitglied werden', page: 'mitglied', summary: excerpt(res.locals.site.membership_text), fee: currentFee(), categories: parsePillars(res.locals.site.categories), f: {}, sent: !!thanks(req, '/mitglied-werden') });
});

router.post('/mitglied-werden', (req, res) => {
  const f = {
    first_name: str(req.body.first_name, 100),
    last_name: str(req.body.last_name, 100),
    email: str(req.body.email, 200),
    phone: str(req.body.phone, 40),
    background: str(req.body.background, 200),
    age: ['16', '18'].includes(req.body.age) ? req.body.age : '',
    message: str(req.body.message, 3000),
    consent: req.body.consent === '1',
  };
  // Lockvogel-Feld: Menschen sehen es nicht, Spam-Programme füllen es aus
  if (str(req.body.website, 200)) return thank(req, res, '/mitglied-werden');
  let error = null;
  if (req.formExpired) error = req.formExpired;
  else if (!f.first_name || !f.last_name) error = 'Bitte gib deinen Vor- und Nachnamen an.';
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) error = 'Bitte gib eine gültige E-Mail-Adresse an.';
  else if (f.phone && !(/^\+?[\d\s/().-]+$/.test(f.phone) && (f.phone.match(/\d/g) || []).length >= 7)) error = 'Die Telefonnummer sieht ungültig aus.';
  else if (!f.age) error = 'Bitte gib an, ob du schon 18 bist. Mitglied werden kannst du ab 16 Jahren.';
  else if (!f.consent) error = 'Bitte bestätige, dass wir deine Angaben dafür speichern dürfen.';
  else if (tooMany('member:' + req.ip, MAX_APPLICATIONS_PER_HOUR)) error = 'Es kamen gerade sehr viele Anmeldungen. Bitte versuche es später nochmals.';
  if (error) {
    res.locals.flash = [{ type: 'error', message: error }];
    return res.status(req.formExpired ? 403 : 400).render('public/mitglied', { title: 'Mitglied werden', page: 'mitglied', summary: excerpt(res.locals.site.membership_text), fee: currentFee(), categories: parsePillars(res.locals.site.categories), f, sent: false });
  }
  recent.get('member:' + req.ip).push(Date.now());
  db.prepare(
    'INSERT INTO applications (first_name, last_name, email, phone, background, message, is_minor) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(f.first_name, f.last_name, f.email, f.phone || null, f.background || null, f.message || null, f.age === '16' ? 1 : 0);
  thank(req, res, '/mitglied-werden');
});

module.exports = router;
