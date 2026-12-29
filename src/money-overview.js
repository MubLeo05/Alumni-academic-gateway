'use strict';
/*
 * Die zwei Fragen, die auf der Seite «Finanzen» zuoberst beantwortet werden:
 *  1. Was bekomme ich noch zurück, und von wem? (myMoney)
 *  2. Wie steht das aktuelle Event da? (eventMoney)
 */
const { db } = require('./db');
const { today } = require('./helpers');
const { directPayoutBlocker } = require('./refunds');
const { settlementsForUser } = require('./settlement');
const { eventStatement } = require('./statement');

const sum = (list) => list.reduce((s, t) => s + t.amount_cents, 0);
const bySchool = (t) => t.refund_by === 'schule';

const PRIVATE_SQL = `SELECT t.*, s.display_name AS submitter, r.role AS reviewer_role, r.position AS reviewer_position,
    e.name AS event_name, e.closed_at AS event_closed_at, e.approved_praes_at, e.approved_quaestor_at
  FROM transactions t
  LEFT JOIN person_names s ON s.id = t.submitted_by
  LEFT JOIN users r ON r.id = t.reviewed_by
  LEFT JOIN events e ON e.id = t.event_id
  WHERE t.kind = 'ausgabe' AND t.paid_by = 'privat' AND t.reimbursed_at IS NULL`;
const ORDER = 'ORDER BY e.date DESC, s.display_name COLLATE NOCASE, t.date, t.id';

/** Wie weit ist eine offene Rückzahlung? Bei der Schule bestätigt die Person den Erhalt selbst. */
function refundState(t) {
  if (bySchool(t)) return 'Die Schule zahlt zurück.';
  if (t.event_closed_at) {
    return t.approved_praes_at && t.approved_quaestor_at ? 'Der Verein zahlt zurück. Freigegeben, die Überweisung folgt.'
      : 'Der Verein zahlt zurück. Präsidium und Quästor müssen die Abrechnung noch freigeben.';
  }
  return directPayoutBlocker(t) ? 'Der Verein zahlt zurück, sobald das Event abgerechnet ist.' : 'Der Verein zahlt zurück. Der Quästor überweist.';
}

/** Alles, was eine Person privat ausgelegt und noch nicht zurückbekommen hat, pro Event und Zahler zusammengefasst. */
function myMoney(userId) {
  const mine = db.prepare(`${PRIVATE_SQL} AND t.submitted_by = ? AND t.status IN ('genehmigt', 'offen') ${ORDER}`).all(userId);
  const open = mine.filter((t) => t.status === 'genehmigt');
  const pending = mine.filter((t) => t.status === 'offen');
  const lines = [];
  for (const t of open) {
    const state = refundState(t);
    let l = lines.find((x) => x.eventId === t.event_id && x.state === state);
    if (!l) lines.push((l = { eventId: t.event_id, name: t.event_name || 'Ohne Event', state, school: bySchool(t), total: 0, ids: [] }));
    l.total += t.amount_cents;
    l.ids.push(t.id);
  }
  return {
    total: sum(open), count: open.length, lines,
    pending: sum(pending), pendingCount: pending.length,
    // Überwiesen, aber von der Person noch nicht bestätigt: zählt nicht mehr als offen
    transferred: settlementsForUser(userId).filter((s) => s.paid_out_at),
  };
}

/** Was allen Personen zusammen noch zurückbezahlt wird, und welche Rechnungen die Schule noch direkt bezahlt. */
function openMoney() {
  const open = db.prepare(`${PRIVATE_SQL} AND t.status = 'genehmigt' ${ORDER}`).all();
  const bills = db.prepare("SELECT amount_cents FROM transactions WHERE kind = 'ausgabe' AND status = 'genehmigt' AND paid_by = 'schule' AND reimbursed_at IS NULL").all();
  const school = sum(open.filter(bySchool));
  return { total: sum(open), count: open.length, persons: new Set(open.map((t) => t.submitted_by)).size, school, club: sum(open) - school, bills: sum(bills) };
}

/**
 * Welches Event ist «aktuell»? Das nächste geplante, sobald für es Geld im Spiel ist (Budget oder Buchung),
 * sonst das letzte, das stattgefunden hat. Gibt es keines von beiden, das nächste geplante.
 */
function currentEventId() {
  const row = db.prepare(
    `SELECT id FROM events e WHERE e.date >= ?
       AND (EXISTS (SELECT 1 FROM budgets b WHERE b.event_id = e.id) OR EXISTS (SELECT 1 FROM transactions t WHERE t.event_id = e.id AND t.status != 'abgelehnt'))
     ORDER BY e.date, e.id LIMIT 1`
  ).get(today())
    || db.prepare('SELECT id FROM events WHERE date < ? ORDER BY date DESC, id DESC LIMIT 1').get(today())
    || db.prepare('SELECT id FROM events ORDER BY date, id LIMIT 1').get();
  return row ? row.id : null;
}

/** Stand eines Events. Einnahmen und Ausgaben sind dieselben wie in der Schlussabrechnung. */
function eventMoney(wantedId) {
  const currentId = currentEventId();
  const e = db.prepare('SELECT * FROM events WHERE id = ?').get(wantedId) || db.prepare('SELECT * FROM events WHERE id = ?').get(currentId);
  if (!e) return null;
  const st = eventStatement(e);
  const receipts = db.prepare("SELECT amount_cents FROM transactions WHERE event_id = ? AND kind = 'ausgabe' AND status = 'offen'").all(e.id);
  const fees = db.prepare("SELECT amount_cents FROM transactions WHERE event_id = ? AND kind = 'einnahme' AND status = 'offen'").all(e.id);
  const open = db.prepare(`${PRIVATE_SQL} AND t.status = 'genehmigt' AND t.event_id = ? ${ORDER}`).all(e.id);
  const persons = [];
  for (const t of open) {
    let p = persons.find((x) => x.id === t.submitted_by && x.school === bySchool(t));
    if (!p) persons.push((p = { id: t.submitted_by, name: t.submitter || '-', school: bySchool(t), total: 0 }));
    p.total += t.amount_cents;
  }
  const bills = st.lines.filter((t) => t.paid_by === 'schule' && !t.reimbursed_at);
  const pending = sum(receipts);
  return {
    event: e, isCurrent: e.id === currentId,
    income: st.incomeTotal, spent: st.expenseTotal, pending, pendingCount: receipts.length, left: st.rest - pending,
    pendingIncome: sum(fees), persons, openTotal: sum(open), bills,
    empty: !st.income.length && !st.lines.length && !receipts.length && !fees.length,
    // Zum Umschalten: die neusten Events, das aktuelle zuerst
    others: db.prepare('SELECT id, name FROM events ORDER BY id = ? DESC, id = ? DESC, date DESC, id DESC LIMIT 4').all(currentId, e.id),
  };
}

module.exports = { myMoney, openMoney, eventMoney };
