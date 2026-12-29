'use strict';
// Rückerstattungen als erledigt markieren: einzeln (Buchungsseite) oder für ein ganzes Event auf einmal.
const { db, tx } = require('./db');
const { isAdmin, hasPosition } = require('./permissions');

/**
 * Darf eine genehmigte Ausgabe direkt als «überwiesen» (bzw. «von der Schule bezahlt») markiert werden?
 * Liefert null wenn ja, sonst den Grund.
 * Private Auslagen zu einem Event: Geld eines Events braucht Präsidium UND Quästor. Hat das Präsidium
 * (Präsidentin, Vize oder Admin) die Quittung genehmigt, ist das erfüllt und der Quästor kann direkt überweisen.
 * Sonst – oder wenn das Event schon abgeschlossen ist – läuft es über die Event-Abrechnung.
 * Zahlt die SCHULE die private Auslage zurück, fliesst kein Vereinsgeld: der Quästor hält nur fest, dass es erledigt ist.
 */
function directPayoutBlocker(t) {
  if (t.kind !== 'ausgabe' || t.status !== 'genehmigt') return 'Die Ausgabe ist noch nicht genehmigt.';
  if (!['privat', 'schule'].includes(t.paid_by)) return 'Bei Zahlungen vom Vereinskonto gibt es nichts zu überweisen.';
  if (t.paid_by === 'privat' && t.event_id && (t.refund_by || 'verein') === 'verein') {
    if (t.event_closed_at) return 'Das Event ist abgeschlossen, die Rückerstattung läuft über die Event-Abrechnung.';
    const reviewer = { role: t.reviewer_role, position: t.reviewer_position };
    if (!(isAdmin(reviewer) || hasPosition(reviewer, 'praesidentin', 'vizepraesident'))) {
      return 'Diese Quittung hat nicht das Präsidium genehmigt. Die Rückerstattung läuft deshalb über die Event-Abrechnung (Freigabe durch Präsidium und Quästor).';
    }
  }
  return null;
}

const GROUPS = {
  schule: { title: 'Die Schule zahlt private Auslagen zurück', button: 'Alles zurückerstattet', done: 'von der Schule zurückerstattet', single: 'Erhalten' },
  rechnung: { title: 'Rechnungen, die die Schule direkt bezahlt', button: 'Alles bezahlt', done: 'von der Schule bezahlt', single: 'Bezahlt' },
  verein: { title: 'Der Verein zahlt private Auslagen zurück', button: 'Alles überwiesen', done: 'überwiesen', single: 'Überwiesen' },
};
const groupOf = (t) => (t.paid_by === 'schule' ? 'rechnung' : t.refund_by === 'schule' ? 'schule' : 'verein');

function eventExpenses(eventId) {
  return db
    .prepare(
      `SELECT t.*, s.display_name AS submitter, r.role AS reviewer_role, r.position AS reviewer_position, e.closed_at AS event_closed_at
       FROM transactions t
       LEFT JOIN person_names s ON s.id = t.submitted_by
       LEFT JOIN users r ON r.id = t.reviewed_by
       LEFT JOIN events e ON e.id = t.event_id
       WHERE t.event_id = ? AND t.kind = 'ausgabe' AND t.status = 'genehmigt' AND t.paid_by IN ('privat', 'schule')
       ORDER BY s.display_name COLLATE NOCASE, t.date, t.id`
    )
    .all(eventId)
    .filter((t) => directPayoutBlocker(t) === null);
}

const sum = (list) => list.reduce((s, t) => s + t.amount_cents, 0);

/** Pro Gruppe: offene Beträge (mit Total pro Person) und die letzte gemeinsame Bestätigung (zum Zurücknehmen). */
function eventRefunds(eventId) {
  const all = eventExpenses(eventId);
  return Object.entries(GROUPS).map(([key, g]) => {
    const mine = all.filter((t) => groupOf(t) === key);
    const open = mine.filter((t) => !t.reimbursed_at);
    const persons = [];
    for (const t of open) {
      let p = persons.find((x) => x.id === t.submitted_by);
      if (!p) persons.push((p = { id: t.submitted_by, name: t.submitter || '-', total: 0, items: [] }));
      p.total += t.amount_cents;
      p.items.push(t);
    }
    const doneItems = mine.filter((t) => t.reimbursed_at);
    const lastAt = doneItems.map((t) => t.reimbursed_at).sort().pop();
    const batch = doneItems.filter((t) => t.reimbursed_at === lastAt);
    return {
      key, ...g, persons, count: open.length, total: sum(open),
      doneCount: doneItems.length, doneTotal: sum(doneItems),
      last: batch.length ? { at: lastAt, count: batch.length, total: sum(batch), byPerson: new Set(batch.map((t) => t.submitted_by)).size === 1 ? batch[0].submitted_by : null } : null,
    };
  }).filter((g) => g.count || g.doneCount);
}

/**
 * Wer darf in dieser Gruppe markieren? Finanzen (Quästor/Admin) alles. Zahlt die Schule eine private Auslage zurück,
 * darf zusätzlich die Person, die das Geld ausgelegt hat, ihre EIGENEN Beträge als erhalten markieren.
 */
const ownOnly = (key) => key === 'schule';

/** Markiert die ausgewählten offenen Beträge einer Gruppe als erledigt. Unpassende ids werden übergangen.
 *  onlyOf: nur Beträge dieser Person (für die Bestätigung der eigenen Rückerstattung). */
function settleGroup(eventId, key, ids, onlyOf = null) {
  const wanted = new Set(ids);
  const list = eventExpenses(eventId).filter((t) => groupOf(t) === key && !t.reimbursed_at && wanted.has(t.id)
    && (onlyOf === null || t.submitted_by === onlyOf));
  tx(() => {
    const now = db.prepare("SELECT datetime('now') AS t").get().t;
    const upd = db.prepare('UPDATE transactions SET reimbursed_at = ? WHERE id = ?');
    list.forEach((t) => upd.run(now, t.id));
  });
  return { count: list.length, total: sum(list) };
}

/** Nimmt die letzte Bestätigung einer Gruppe zurück (onlyOf: nur wenn sie ausschliesslich diese Person betrifft). */
function undoLast(eventId, key, at, onlyOf = null) {
  const g = eventRefunds(eventId).find((x) => x.key === key);
  if (!g || !g.last || g.last.at !== at) return null;
  if (onlyOf !== null && g.last.byPerson !== onlyOf) return null;
  const list = eventExpenses(eventId).filter((t) => groupOf(t) === key && t.reimbursed_at === at);
  tx(() => list.forEach((t) => db.prepare('UPDATE transactions SET reimbursed_at = NULL WHERE id = ?').run(t.id)));
  return { count: list.length, total: sum(list) };
}

// ---------- Übersicht über alle Events ----------
const OPEN_SQL = `SELECT t.*, s.display_name AS submitter, r.role AS reviewer_role, r.position AS reviewer_position,
    e.closed_at AS event_closed_at, e.name AS event_name, e.date AS event_date
  FROM transactions t
  LEFT JOIN person_names s ON s.id = t.submitted_by
  LEFT JOIN users r ON r.id = t.reviewed_by
  LEFT JOIN events e ON e.id = t.event_id
  WHERE t.kind = 'ausgabe' AND t.status = 'genehmigt' AND t.paid_by IN ('privat', 'schule') AND t.reimbursed_at IS NULL
  ORDER BY s.display_name COLLATE NOCASE, e.date, t.date, t.id`;

/**
 * Offene Rückerstattungen, gruppiert wie auf der Event-Seite und darin pro Person.
 * onlyOf: nur was diese Person selbst zurückbekommt, also ohne Rechnungen, die die Schule direkt bezahlt (null = alles, nur für Finanzen).
 * finance: darf alles markieren; sonst nur eigene Rückzahlungen durch die Schule (g.mayMark).
 * viaSettlement: Beträge, die über die Event-Abrechnung laufen (dort freigeben und überweisen).
 */
function allOpenRefunds(onlyOf = null, finance = false) {
  let all = db.prepare(OPEN_SQL).all();
  if (onlyOf !== null) all = all.filter((t) => t.submitted_by === onlyOf && t.paid_by === 'privat');
  const ready = all.filter((t) => directPayoutBlocker(t) === null);
  const viaSettlement = all.filter((t) => directPayoutBlocker(t) !== null);
  const groups = Object.entries(GROUPS).map(([key, g]) => {
    const persons = [];
    for (const t of ready.filter((x) => groupOf(x) === key)) {
      let p = persons.find((x) => x.id === t.submitted_by);
      if (!p) persons.push((p = { id: t.submitted_by, name: t.submitter || '-', total: 0, items: [] }));
      p.total += t.amount_cents;
      p.items.push(t);
    }
    return { key, ...g, persons, mayMark: finance || (onlyOf !== null && ownOnly(key)),
      count: persons.reduce((n, p) => n + p.items.length, 0), total: persons.reduce((n, p) => n + p.total, 0) };
  }).filter((g) => g.count);
  const events = [...new Map(viaSettlement.map((t) => [t.event_id, { id: t.event_id, name: t.event_name }])).values()];
  return { groups, total: sum(ready), count: ready.length, viaSettlement: { count: viaSettlement.length, total: sum(viaSettlement), events } };
}

/** Markiert die ausgewählten offenen Beträge (über alle Events) als erledigt. Unpassende ids werden übergangen.
 *  finance: alles; sonst nur eigene Rückzahlungen durch die Schule (onlyOf = eigene Person). */
function settleIds(ids, onlyOf = null, finance = false) {
  const wanted = new Set(ids);
  const list = allOpenRefunds(finance ? null : onlyOf, finance).groups.filter((g) => g.mayMark)
    .flatMap((g) => g.persons.flatMap((p) => p.items)).filter((t) => wanted.has(t.id));
  tx(() => {
    const now = db.prepare("SELECT datetime('now') AS t").get().t;
    const upd = db.prepare('UPDATE transactions SET reimbursed_at = ? WHERE id = ? AND reimbursed_at IS NULL');
    list.forEach((t) => upd.run(now, t.id));
  });
  return { count: list.length, total: sum(list) };
}

module.exports = { directPayoutBlocker, GROUPS, eventRefunds, settleGroup, undoLast, ownOnly, allOpenRefunds, settleIds };
