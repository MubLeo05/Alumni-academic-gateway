'use strict';
// Schutz vor mehrfachem Absenden: Klickt jemand bei langsamer Verbindung mehrmals, kommt dasselbe Formular mehrmals an.
// Nur das erste wird ausgeführt, die anderen erhalten dieselbe Antwort (Weiterleitung).
// Erkannt wird das am Formularschlüssel (_csrf): Er ist bei jedem Aufbau einer Seite neu (siehe src/middleware.js).
// Wer die Seite neu öffnet und dasselbe nochmals schickt, tut das also mit Absicht, und es wird ausgeführt.
const crypto = require('node:crypto');
const { removeFile } = require('./helpers');

const KEEP_MS = 30 * 1000; // so lange gilt ein gleiches Formular nach der ersten Antwort noch als Doppelklick
const MAX_WAIT_MS = 2 * 60 * 1000; // falls die erste Anfrage nie beantwortet wird
const seen = new Map(); // Prüfsumme -> { done: Promise, answer: { status, location, cookies } | null }

const filesOf = (req) => [req.file, ...(req.files || [])].filter(Boolean);

function keyOf(req) {
  const sid = /(?:^|;\s*)aag\.sid=([^;]+)/.exec(req.headers.cookie || '');
  if (!sid || !req.body || typeof req.body._csrf !== 'string') return null;
  const files = filesOf(req).map((f) => [f.originalname, f.size]);
  return crypto.createHash('sha256').update(JSON.stringify([sid[1], req.originalUrl, req.body, files])).digest('hex');
}

/** Führt gleiche Formulare nacheinander aus und wiederholt nach einer Weiterleitung nur deren Antwort. */
async function once(req, res, next) {
  // Anfragen aus app.js (Umschalter, Passwort anzeigen) nennen den gewünschten Zustand und dürfen sich wiederholen
  if (req.method !== 'POST' || req.get('Accept') === 'application/json') return next();
  // Bei Formularen mit Datei läuft once ein zweites Mal (withUpload). War der Inhalt schon beim ersten Mal lesbar, nicht auf sich selbst warten
  if (req.onceChecked) return next();
  const key = keyOf(req);
  if (!key) return next();
  req.onceChecked = true;

  while (seen.has(key)) {
    const { done, answer } = seen.get(key);
    if (answer) {
      filesOf(req).forEach((f) => removeFile(f.path)); // schon mit der ersten Anfrage gespeichert
      if (answer.cookies) res.set('Set-Cookie', answer.cookies); // z.B. die neue Sitzung nach dem Login
      return res.redirect(answer.status, answer.location);
    }
    await done;
  }

  let release;
  const entry = { done: new Promise((resolve) => { release = resolve; }), answer: null };
  seen.set(key, entry);
  const finish = () => {
    clearTimeout(timer);
    const location = res.getHeader('Location');
    if (res.statusCode >= 300 && res.statusCode < 400 && location) {
      entry.answer = { status: res.statusCode, location, cookies: res.getHeader('Set-Cookie') };
      setTimeout(() => seen.delete(key), KEEP_MS).unref();
    } else if (seen.get(key) === entry) seen.delete(key); // Fehlermeldung: Der nächste Versuch zählt normal
    release();
  };
  const timer = setTimeout(finish, MAX_WAIT_MS).unref();
  // Nicht auf «finish» oder «close» hören: Beim zweiten Klick bricht der Browser die erste Anfrage ab, ausgeführt wird sie trotzdem
  const end = res.end;
  res.end = function (...args) {
    const out = end.apply(this, args);
    finish();
    return out;
  };
  next();
}

module.exports = { once };
