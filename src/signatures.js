'use strict';
/*
 * Elektronische Unterschriften unter der Schlussabrechnung.
 *  - Nur Präsidium und Quästor unterschreiben, und zwar bei der Freigabe.
 *  - Gespeichert werden Name und Amt zum Zeitpunkt der Unterschrift, die Zeit und die gezeichnete Linie.
 *  - Jede Unterschrift gehört zu genau einem Stand der Abrechnung (fingerprint). Ändert sich danach eine Zahl oder
 *    eine Position, gilt sie nicht mehr und erscheint nicht mehr in der Abrechnung.
 *  - In der «Ansicht als …» unterschreibt niemand, auch nicht in der Testphase (siehe src/routes/events.js).
 */
const crypto = require('node:crypto');
const { db } = require('./db');
const { POSITIONS, positionsOf } = require('./permissions');
const { officialName } = require('./identity');
const { stamp } = require('./helpers');

// Zeichenfläche: Koordinaten der Linie liegen immer in diesem Feld (gleiche Werte im viewBox der Seiten und in app.js)
const WIDTH = 600;
const HEIGHT = 200;
const MAX_LENGTH = 40000;

const officeOf = (u) => positionsOf(u).map((k) => POSITIONS[k]).join(', ') || 'Admin';

/**
 * Gezeichnete Linie prüfen. Format: Striche mit ';' getrennt, Punkte mit Leerzeichen, z.B. "10,20 14,25;80,30 90,31".
 * Liefert den Pfad für <path d="…"> oder null, wenn nichts Brauchbares gezeichnet wurde.
 */
function parseDrawing(input) {
  if (typeof input !== 'string' || input.length > MAX_LENGTH) return null;
  if (!/^\d{1,3},\d{1,3}(?:[ ;]\d{1,3},\d{1,3})*$/.test(input)) return null;
  const strokes = input.split(';').map((s) => s.split(' ').map((p) => p.split(',').map(Number)));
  const points = strokes.flat();
  if (points.some(([x, y]) => x > WIDTH || y > HEIGHT)) return null;
  // Ein Punkt oder ein kurzer Strich aus Versehen ist keine Unterschrift
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const span = (list) => list.reduce((a, b) => Math.max(a, b)) - list.reduce((a, b) => Math.min(a, b));
  if (points.length < 5 || span(xs) + span(ys) < 60) return null;
  // Einzelne Punkte (i-Punkt) als Linie der Länge 0, damit sie mit runden Enden sichtbar sind
  return strokes.map((s) => `M${s[0].join(' ')}L${(s.length > 1 ? s.slice(1) : s).map((p) => p.join(' ')).join(' ')}`).join('');
}

/** Kennung des Inhalts der Abrechnung. Namen und der Stand der Rückzahlungen zählen bewusst nicht dazu, sie ändern sich ohne Einfluss auf die Zahlen. */
function fingerprint(e, s) {
  const content = [
    [e.name, e.date, e.location || ''],
    s.income.map((i) => [i.label, i.amount_cents]),
    s.lines.map((t) => [t.id, t.date, t.description, t.amount_cents, t.paid_by, t.submitted_by, t.receipt_file])
      .sort((a, b) => a[0] - b[0]),
    [s.incomeTotal, s.expenseTotal],
  ];
  return crypto.createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

/** Kennung von allem, was man vor der Freigabe sieht: die Abrechnung und die Beträge, die der Verein überweist. */
const releaseStamp = (e, s) => stamp(fingerprint(e, s), e.closed_at,
  db.prepare('SELECT user_id, amount_cents FROM event_settlements WHERE event_id = ? ORDER BY user_id').all(e.id));

/** Hat diese Person die Abrechnung freigegeben (und gilt die Freigabe noch)? */
const isApprover = (e, userId) => (!!e.approved_praes_at && e.approved_praes_by === userId) || (!!e.approved_quaestor_at && e.approved_quaestor_by === userId);

/** Alle Unterschriften eines Events; valid = gilt für den heutigen Stand der Abrechnung und die Freigabe besteht noch. */
function signaturesFor(e, statement) {
  const now = fingerprint(e, statement);
  return db.prepare('SELECT * FROM statement_signatures WHERE event_id = ? ORDER BY signed_at, user_id').all(e.id)
    .map((x) => ({ ...x, valid: !!e.closed_at && x.fingerprint === now && isApprover(e, x.user_id) }));
}

function saveSignature(e, statement, user, drawing) {
  db.prepare(
    `INSERT INTO statement_signatures (event_id, user_id, name, office, drawing, fingerprint) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(event_id, user_id) DO UPDATE SET name = excluded.name, office = excluded.office, drawing = excluded.drawing,
       fingerprint = excluded.fingerprint, signed_at = datetime('now')`
  ).run(e.id, user.id, officialName(user.id), officeOf(user), drawing, fingerprint(e, statement));
}

const removeSignature = (eventId, userId) => db.prepare('DELETE FROM statement_signatures WHERE event_id = ? AND user_id = ?').run(eventId, userId);
const clearSignatures = (eventId) => db.prepare('DELETE FROM statement_signatures WHERE event_id = ?').run(eventId);

module.exports = { WIDTH, HEIGHT, releaseStamp, isApprover, parseDrawing, signaturesFor, saveSignature, removeSignature, clearSignatures };
