'use strict';
// Sammelbuchungen für Beiträge: Statt einer Buchung pro Person gibt es pro Event bzw. pro
// Beitragsperiode genau eine Einnahme, deren Betrag sich automatisch aus den Zahlungen ergibt.
const { db } = require('./db');
const { today } = require('./helpers');

function upsertSourceTx(source, { amount, date, description, category, eventId }) {
  const existing = db.prepare('SELECT id FROM transactions WHERE source = ?').get(source);
  if (amount <= 0) {
    if (existing) db.prepare('DELETE FROM transactions WHERE id = ?').run(existing.id);
    return;
  }
  if (existing) {
    db.prepare(
      'UPDATE transactions SET amount_cents = ?, date = ?, description = ?, category = ?, event_id = ? WHERE id = ?'
    ).run(amount, date, description, category, eventId || null, existing.id);
  } else {
    db.prepare(
      `INSERT INTO transactions (kind, amount_cents, date, description, category, event_id, status, source, reviewed_at)
       VALUES ('einnahme', ?, ?, ?, ?, ?, 'genehmigt', ?, datetime('now'))`
    ).run(amount, date, description, category, eventId || null, source);
  }
}

/** Teilnahmebeiträge eines Events neu berechnen. */
function syncEventFees(eventId) {
  const e = db.prepare('SELECT id, name, date FROM events WHERE id = ?').get(eventId);
  if (!e) return;
  const total = db.prepare('SELECT COALESCE(SUM(paid_cents), 0) AS t FROM guests WHERE event_id = ? AND paid_at IS NOT NULL').get(e.id).t;
  upsertSourceTx(`eventfees:${e.id}`, {
    amount: total, date: e.date, description: `Teilnahmebeiträge ${e.name}`, category: 'Teilnahmebeiträge', eventId: e.id,
  });
}

/** Mitgliederbeiträge einer Beitragsperiode neu berechnen. */
function syncMemberFees(periodId) {
  const p = db.prepare('SELECT id, label FROM fee_periods WHERE id = ?').get(periodId);
  if (!p) return;
  const row = db
    .prepare('SELECT COALESCE(SUM(amount_cents), 0) AS t, MAX(paid_at) AS last FROM member_payments WHERE period_id = ?')
    .get(p.id);
  upsertSourceTx(`memberfees:${p.id}`, {
    amount: row.t, date: row.last ? row.last.slice(0, 10) : today(), description: `Mitgliederbeiträge ${p.label}`,
    category: 'Mitgliederbeiträge',
  });
}

/** Wohin eine automatische Buchung gehört (für Links und Hinweise). */
function sourceInfo(source) {
  const m = /^(eventfees|memberfees):(\d+)$/.exec(source || '');
  if (!m) return null;
  return m[1] === 'eventfees'
    ? { label: 'Teilnahmebeiträge des Events', href: `/events/${m[2]}` }
    : { label: 'Mitgliederbeiträge', href: `/mitglieder?periode=${m[2]}` };
}

/** Aktuelles Semester nach Schweizer Hochschulkalender: HS (Aug–Jan), FS (Feb–Jul). */
function currentSemester(date = today()) {
  const [y, m] = date.split('-').map(Number);
  if (m >= 8) return `HS ${y}`;
  if (m === 1) return `HS ${y - 1}`;
  return `FS ${y}`;
}

function semesterSuggestions() {
  const now = currentSemester();
  const [kind, year] = now.split(' ');
  const y = Number(year);
  return kind === 'HS'
    ? [`FS ${y}`, now, `FS ${y + 1}`, `HS ${y + 1}`]
    : [`HS ${y - 1}`, now, `HS ${y}`, `FS ${y + 1}`];
}

module.exports = { syncEventFees, syncMemberFees, sourceInfo, currentSemester, semesterSuggestions };
