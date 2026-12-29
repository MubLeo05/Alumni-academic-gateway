'use strict';
/*
 * Schlussabrechnung eines Events (zum Drucken bzw. als PDF speichern), automatisch aus den Buchungen:
 *  - Übersicht: Einnahmen (Budgets der Schule für das Event + übrige genehmigte Einnahmen), Ausgaben, Restguthaben
 *  - Abrechnung pro Person: Positionen, ausgelegt, zu überweisen (nur private Auslagen)
 *  - alle Einzelpositionen
 * Was die Schule direkt bezahlt hat, erscheint als «Academic Gateway», was vom Vereinskonto bezahlt wurde als «Vereinskonto».
 */
const { db } = require('./db');

const SCHOOL = 'Academic Gateway';
const CLUB = 'Vereinskonto';
const payerOf = (t) => (t.paid_by === 'schule' ? SCHOOL : t.paid_by === 'privat' ? t.submitter || '-' : CLUB);
const sum = (list, f = (x) => x.amount_cents) => list.reduce((s, x) => s + f(x), 0);

function eventStatement(e) {
  const budgets = db.prepare("SELECT id, title, amount_cents FROM budgets WHERE event_id = ? ORDER BY id").all(e.id);
  const tx = db.prepare(
    `SELECT t.*, u.display_name AS submitter FROM transactions t LEFT JOIN person_names u ON u.id = t.submitted_by
     WHERE t.event_id = ? AND t.status = 'genehmigt' ORDER BY t.date, t.id`
  ).all(e.id);
  // Die Überweisung der Schule zu einem Budget dieses Events ist dasselbe Geld wie das Budget selbst: nicht nochmals zählen.
  // Zahlungen aus einem Semesterbudget bleiben drin, weil dieses Budget hier nicht aufgeführt ist.
  const budgetIds = new Set(budgets.map((b) => b.id));
  const incomeTx = tx.filter((t) => t.kind === 'einnahme' && !budgetIds.has(t.budget_id));
  const expenses = tx.filter((t) => t.kind === 'ausgabe').map((t) => ({ ...t, payer: payerOf(t) }));

  const income = [
    ...budgets.map((b) => ({ label: `${b.title} (Budget ${SCHOOL})`, amount_cents: b.amount_cents })),
    ...incomeTx.map((t) => ({ label: t.description, amount_cents: t.amount_cents })),
  ];

  // Pro Person in der Reihenfolge des ersten Auftretens (wie in der Liste der Einzelpositionen)
  const persons = [];
  for (const t of expenses) {
    let p = persons.find((x) => x.name === t.payer);
    if (!p) persons.push((p = { name: t.payer, count: 0, spent: 0, transfer: 0, done: 0 }));
    p.count++;
    p.spent += t.amount_cents;
    if (t.paid_by === 'privat') { p.transfer += t.amount_cents; if (t.reimbursed_at) p.done += t.amount_cents; }
  }
  // Einzelpositionen nach Person gruppiert, innerhalb nach Datum
  const lines = persons.flatMap((p) => expenses.filter((t) => t.payer === p.name));

  const praesidentin = db.prepare("SELECT p.display_name FROM users u JOIN person_names p ON p.id = u.id WHERE u.active = 1 AND (',' || COALESCE(u.position, '') || ',') LIKE '%,praesidentin,%'").get();
  const openReceipts = db.prepare("SELECT COUNT(*) n FROM transactions WHERE event_id = ? AND kind = 'ausgabe' AND status = 'offen'").get(e.id).n;
  const openIncome = db.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS s FROM transactions WHERE event_id = ? AND kind = 'einnahme' AND status = 'offen'").get(e.id).s;
  return {
    income, incomeTotal: sum(income), expenseTotal: sum(expenses), rest: sum(income) - sum(expenses),
    persons, lines, count: expenses.length,
    spentTotal: sum(persons, (p) => p.spent), transferTotal: sum(persons, (p) => p.transfer), doneTotal: sum(persons, (p) => p.done),
    hasSchool: persons.some((p) => p.name === SCHOOL), hasClub: persons.some((p) => p.name === CLUB),
    signer: praesidentin ? praesidentin.display_name : null,
    openReceipts, openIncome, final: !!e.closed_at,
  };
}

module.exports = { eventStatement };
