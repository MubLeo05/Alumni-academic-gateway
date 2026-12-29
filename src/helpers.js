'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');

const {
  POSITIONS, ACCOUNT_TYPES, positionsOf, isAdmin, canFinance, canManageAllEvents, canManageAllPolls, canManageMembers,
} = require('./permissions');
const STATUS_LABELS = { offen: 'Offen', genehmigt: 'Genehmigt', abgelehnt: 'Abgelehnt' };
const CHOICE_LABELS = { ja: 'Ja', nein: 'Nein', enthaltung: 'Enthaltung' };
const PAID_BY = {
  privat: 'Privat ausgelegt (Rückerstattung)',
  verein: 'Vereinskonto',
  schule: 'Rechnung, Schule zahlt direkt',
};

/** Zahlungsart einer Ausgabe in Worten, inkl. wer eine private Auslage zurückzahlt. */
function paidByLabel(t) {
  if (t.paid_by === 'privat') {
    if (t.refund_by === 'schule') return 'Privat ausgelegt, Rückerstattung durch die Schule';
    if (t.refund_by === 'verein') return 'Privat ausgelegt, Rückerstattung durch den Verein';
    return 'Privat ausgelegt. Wer zurückzahlt, wird bei der Genehmigung festgelegt';
  }
  return PAID_BY[t.paid_by] || '';
}

/** Wie heisst «erledigt» bei dieser Ausgabe? */
function settledLabel(t) {
  if (t.paid_by === 'schule') return 'von der Schule bezahlt';
  if (t.paid_by === 'privat' && t.refund_by === 'schule') return 'von der Schule zurückerstattet';
  return 'überwiesen';
}

function fmtCHF(cents) {
  const value = (Number(cents) || 0) / 100;
  return 'CHF ' + value.toLocaleString('de-CH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** 'YYYY-MM-DD' -> 'TT.MM.JJJJ' */
function fmtDate(iso) {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
}

/** 'YYYY-MM-DD' -> 'Donnerstag, 12. November 2026' */
function fmtDateLong(iso) {
  const d = new Date(`${String(iso).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return fmtDate(iso);
  return d.toLocaleDateString('de-CH', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

/** SQLite-UTC-Zeitstempel -> lokale Zeit in Zürich */
function fmtDateTime(ts) {
  if (!ts) return '';
  const d = new Date(ts.replace(' ', 'T') + 'Z');
  if (Number.isNaN(d.getTime())) return ts;
  return d.toLocaleString('de-CH', { timeZone: 'Europe/Zurich', dateStyle: 'short', timeStyle: 'short' });
}

// Höchster Betrag, den man eingeben kann: CHF 1'000'000. Viel grössere Zahlen könnte die Datenbank nicht mehr als Rappen liefern.
const MAX_CENTS = 100000000;

/** '1’234.50', '12,5', '80' -> Rappen als Integer, sonst null (auch bei Beträgen über MAX_CENTS) */
function parseAmount(input) {
  if (typeof input !== 'string') return null;
  const s = input.trim().replace(/['’\s]/g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const cents = Math.round(parseFloat(s) * 100);
  return cents > 0 && cents <= MAX_CENTS ? cents : null;
}

function centsToInput(cents) {
  return ((Number(cents) || 0) / 100).toFixed(2);
}

/** Nur Tage, die es gibt: Aus dem 31. Februar würde JavaScript sonst stillschweigend den 3. März machen. */
function isIsoDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function today() {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Zurich' });
}

function str(v, max = 2000) {
  // Browser schicken Zeilenumbrüche als zwei Zeichen, zählen sie bei maxlength aber als eines
  return typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim().slice(0, max) : '';
}

function flash(req, type, message) {
  if (!req.session.flash) req.session.flash = [];
  req.session.flash.push({ type, message });
}

/** Gut lesbares Zufallspasswort (ohne verwechselbare Zeichen). */
function randomPassword(length = 14) {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < length; i++) out += alphabet[crypto.randomInt(alphabet.length)];
  return out;
}

/**
 * Kennung eines Stands. Formulare schicken sie mit (Feld «seen»), damit niemand aus einem alten Fenster etwas
 * genehmigt oder überschreibt, das sich inzwischen geändert hat.
 */
const stamp = (...values) => crypto.createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 24);

/** Was man beim Prüfen einer Buchung vor sich hat. Hat sich davon etwas geändert, muss man sie zuerst nochmals anschauen. */
const reviewStamp = (t) => stamp(t.kind, t.amount_cents, t.date, t.description, t.event_id, t.paid_by, t.submitted_by, t.receipt_file, t.status);

/**
 * Wohin es nach dem Login weitergeht: zur Event-Anmeldung oder zu einer Seite des Mitgliederbereichs.
 * Nur Adressen dieser Website (keine fremden), sonst ''.
 */
const nextPath = (v) => (typeof v === 'string' && v.length <= 300
  && (/^\/anlaesse\/\d{1,9}\/anmelden$/.test(v)
    || /^\/mitgliederbereich(?!\/(?:login|logout|ansicht|passwort-(?:neu|vergessen))(?:[/?]|$))(?:\/[\w.-]+)+(?:\?[\w=&%.+~-]*)?$/.test(v)) ? v : '');
const loginUrl = (target) => `/mitgliederbereich/login${nextPath(target) ? `?weiter=${encodeURIComponent(target)}` : ''}`;

/** Seite dieser Website, von der ein Formular kam (oder '') */
function refererPath(req) {
  try { const u = new URL(req.get('Referer')); return u.host === req.get('host') ? u.pathname + u.search : ''; } catch { return ''; }
}

/** Resultat einer Abstimmung. Bei Stimmengleichheit entscheidet der Vorstand, nicht die Website. */
function pollResult(yes, no) {
  if (yes > no) return { label: 'Angenommen', badge: 'badge-ok' };
  if (no > yes) return { label: 'Abgelehnt', badge: 'badge-bad' };
  return { label: yes ? 'Stimmengleichheit' : 'Keine gültigen Stimmen', badge: 'badge-warn' };
}

/** Wurde das Formular mit einem älteren Stand geöffnet? Ohne Kennung (Seite von vor der Änderung) gilt es als aktuell. */
const isStale = (req, current) => typeof req.body.seen === 'string' && req.body.seen !== current;

/** Meldung beim Speichern aus einem alten Fenster. fields: { Bezeichnung: [gespeichert, eingegeben] } */
function staleMessage(what, fields) {
  const other = Object.entries(fields).filter(([, [saved, typed]]) => String(saved ?? '') !== String(typed ?? ''))
    .map(([label, [saved]]) => `${label} «${String(saved ?? '').slice(0, 80) || 'leer'}»`);
  return `${what} wurde geändert, während du es offen hattest. Es ist noch nichts gespeichert.${
    other.length ? ` Gespeichert ist zurzeit: ${other.join(', ')}.` : ''} Mit nochmaligem Speichern gelten deine Angaben unten.`;
}

function removeFile(filePath) {
  if (!filePath) return;
  fs.unlink(filePath, () => {});
}

function csvEscape(v) {
  const s = v == null ? '' : String(v);
  // Formel-Injection in Excel verhindern
  const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
  return /[";\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

function toCsv(header, rows) {
  // Semikolon + BOM, damit Excel (de-CH) die Datei direkt korrekt öffnet.
  return '\uFEFF' + [header, ...rows].map((r) => r.map(csvEscape).join(';')).join('\r\n') + '\r\n';
}

// Ändert sich, sobald CSS oder JS geändert werden (auch ohne Neustart), damit Browser sofort die neue Fassung laden.
const ASSET_FILES = ['style.css', 'members.css', 'app.js', 'statement.css', 'transition.css', 'menu.js', 'preload.js', 'motion.css', 'motion.js'].map((f) => require('node:path').join(__dirname, '..', 'public', f));
function assetVersion() {
  let newest = 0;
  for (const f of ASSET_FILES) {
    try { newest = Math.max(newest, fs.statSync(f).mtimeMs); } catch { /* fehlt: ignorieren */ }
  }
  return Math.round(newest).toString(36);
}

function locals(req, res, next) {
  res.locals.assetVersion = assetVersion();
  res.locals.currentUser = req.user;
  // Meldungen erst beim tatsächlichen Anzeigen einer Seite verbrauchen (nicht bei Weiterleitungen)
  res.locals.flash = req.session.flash || [];
  const render = res.render.bind(res);
  res.render = (...args) => {
    if (res.locals.flash === req.session.flash) delete req.session.flash;
    return render(...args);
  };
  res.locals.path = req.path;
  res.locals.originalUrl = req.originalUrl;
  Object.assign(res.locals, {
    fmtCHF, fmtDate, fmtDateLong, fmtDateTime, centsToInput, today, reviewStamp,
    POSITIONS, ACCOUNT_TYPES, STATUS_LABELS, CHOICE_LABELS, PAID_BY, paidByLabel, settledLabel, positionsOf,
    isMemberOnly: !!req.user && req.user.account_type === 'mitglied',
    isSchool: !!req.user && req.user.account_type === 'schule',
    isFinance: canFinance(req.user),
    isAdmin: isAdmin(req.user),
    canManageAllEvents: canManageAllEvents(req.user),
    canManageAllPolls: canManageAllPolls(req.user),
    canManageMembers: canManageMembers(req.user),
  });
  next();
}

module.exports = {
  POSITIONS, STATUS_LABELS, CHOICE_LABELS, PAID_BY, paidByLabel, settledLabel,
  fmtCHF, fmtDate, fmtDateLong, fmtDateTime, parseAmount, centsToInput, isIsoDate, today, str, stamp, reviewStamp, isStale, staleMessage, nextPath, loginUrl, refererPath, pollResult,
  flash, randomPassword, removeFile, toCsv, locals, assetVersion,
};
