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

/** '1’234.50', '12,5', '80' -> Rappen als Integer, sonst null */
function parseAmount(input) {
  if (typeof input !== 'string') return null;
  const s = input.trim().replace(/['’\s]/g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const cents = Math.round(parseFloat(s) * 100);
  return cents > 0 ? cents : null;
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

/** Abdruck von allem, was beim Genehmigen auf der Seite stand. Hat sich inzwischen etwas geändert, gilt die Genehmigung nicht. */
const reviewStamp = (t) => crypto.createHash('sha256')
  .update(JSON.stringify([t.kind, t.amount_cents, t.date, t.description, t.submitted_by, t.paid_by, t.event_id, t.receipt_file])).digest('hex').slice(0, 16);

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
const ASSET_FILES = ['style.css', 'members.css', 'app.js', 'statement.css', 'transition.css', 'menu.js', 'preload.js'].map((f) => require('node:path').join(__dirname, '..', 'public', f));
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
  fmtCHF, fmtDate, fmtDateLong, fmtDateTime, parseAmount, centsToInput, isIsoDate, today, str,
  flash, randomPassword, reviewStamp, removeFile, toCsv, locals, assetVersion,
};
