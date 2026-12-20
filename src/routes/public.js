'use strict';
// Öffentliche Vereinswebsite: für alle sichtbar, ohne Login.
const express = require('express');
const { db } = require('../db');
const { siteContent } = require('../site');
const { POSITIONS, positionsOf } = require('../permissions');
const { flash, str, today } = require('../helpers');

const router = express.Router();

// Allgemeine Daten für alle öffentlichen Seiten
router.use((req, res, next) => {
  res.locals.site = siteContent();
  next();
});

function publicEvents(upcoming, limit) {
  return db
    .prepare(
      `SELECT id, name, date, location, public_text FROM events
       WHERE is_public = 1 AND date ${upcoming ? '>=' : '<'} ?
       ORDER BY date ${upcoming ? 'ASC' : 'DESC'} LIMIT ?`
    )
    .all(today(), limit);
}

function currentFee() {
  return db.prepare('SELECT label, amount_cents FROM fee_periods ORDER BY created_at DESC, id DESC LIMIT 1').get() || null;
}

function board() {
  const users = db.prepare("SELECT display_name, position FROM users WHERE active = 1 AND account_type = 'vorstand' AND position IS NOT NULL").all();
  return Object.keys(POSITIONS)
    .map((key) => ({ label: POSITIONS[key], holder: users.find((u) => positionsOf(u).includes(key)) }))
    .filter((b) => b.holder)
    .map((b) => ({ label: b.label, name: b.holder.display_name }));
}

router.get('/', (req, res) => {
  res.render('public/home', { title: 'Startseite', page: 'home', events: publicEvents(true, 3) });
});

router.get('/verein', (req, res) => {
  const site = res.locals.site;
  res.render('public/verein', { title: 'Verein', page: 'verein', board: site.show_board ? board() : [] });
});

router.get('/anlaesse', (req, res) => {
  res.render('public/anlaesse', {
    title: 'Anlässe', page: 'anlaesse', upcoming: publicEvents(true, 50), past: publicEvents(false, 12),
  });
});

router.get('/kontakt', (req, res) => {
  res.render('public/kontakt', { title: 'Kontakt', page: 'kontakt' });
});

router.get('/datenschutz', (req, res) => {
  res.render('public/datenschutz', { title: 'Datenschutz', page: 'datenschutz' });
});

// ---------- Mitglied werden ----------
// Schutz gegen Spam: unsichtbares Lockvogel-Feld und max. 5 Anmeldungen pro Stunde und IP
const recent = new Map();
function tooMany(ip) {
  const now = Date.now();
  const list = (recent.get(ip) || []).filter((t) => now - t < 60 * 60 * 1000);
  recent.set(ip, list);
  return list.length >= 5;
}

router.get('/mitglied-werden', (req, res) => {
  res.render('public/mitglied', { title: 'Mitglied werden', page: 'mitglied', fee: currentFee(), f: {}, sent: req.query.danke === '1' });
});

router.post('/mitglied-werden', (req, res) => {
  const f = {
    first_name: str(req.body.first_name, 100),
    last_name: str(req.body.last_name, 100),
    email: str(req.body.email, 200),
    phone: str(req.body.phone, 40),
    background: str(req.body.background, 200),
    message: str(req.body.message, 3000),
  };
  // Lockvogel-Feld: Menschen sehen es nicht, Spam-Programme füllen es aus
  if (str(req.body.website, 200)) return res.redirect('/mitglied-werden?danke=1');
  let error = null;
  if (!f.first_name || !f.last_name) error = 'Bitte gib deinen Vor- und Nachnamen an.';
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) error = 'Bitte gib eine gültige E-Mail-Adresse an.';
  else if (f.phone && !(/^\+?[\d\s/().-]+$/.test(f.phone) && (f.phone.match(/\d/g) || []).length >= 7)) error = 'Die Telefonnummer sieht ungültig aus.';
  else if (req.body.consent !== '1') error = 'Bitte bestätige, dass wir deine Angaben dafür speichern dürfen.';
  else if (tooMany(req.ip)) error = 'Es kamen gerade sehr viele Anmeldungen. Bitte versuche es später nochmals.';
  if (error) {
    res.locals.flash = [{ type: 'error', message: error }];
    return res.status(400).render('public/mitglied', { title: 'Mitglied werden', page: 'mitglied', fee: currentFee(), f, sent: false });
  }
  recent.get(req.ip).push(Date.now());
  db.prepare(
    'INSERT INTO applications (first_name, last_name, email, phone, background, message) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(f.first_name, f.last_name, f.email, f.phone || null, f.background || null, f.message || null);
  res.redirect('/mitglied-werden?danke=1');
});

module.exports = router;
