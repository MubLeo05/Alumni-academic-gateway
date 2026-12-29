'use strict';
const { db } = require('./db');

/**
 * Budgets mit Kennzahlen:
 *  received = genehmigte Einnahmen mit diesem Budget (Überweisung der Schule)
 *  spent    = genehmigte Ausgaben, pending = offene Ausgaben
 *  remaining = Budget − ausgegeben − offen
 */
function budgetStats(where = '', params = []) {
  return db
    .prepare(
      `SELECT b.*, e.name AS event_name, e.date AS event_date,
         COALESCE(SUM(CASE WHEN t.kind = 'einnahme' AND t.status = 'genehmigt' THEN t.amount_cents END), 0) AS received,
         COALESCE(SUM(CASE WHEN t.kind = 'ausgabe'  AND t.status = 'genehmigt' THEN t.amount_cents END), 0) AS spent,
         COALESCE(SUM(CASE WHEN t.kind = 'ausgabe'  AND t.status = 'offen'     THEN t.amount_cents END), 0) AS pending
       FROM budgets b
       LEFT JOIN events e ON e.id = b.event_id
       LEFT JOIN transactions t ON t.budget_id = b.id
       ${where}
       GROUP BY b.id
       ORDER BY COALESCE(e.date, b.created_at) DESC`
    )
    .all(...params)
    .map((b) => ({ ...b, remaining: b.amount_cents - b.spent - b.pending }));
}

/** Budget, dem Ausgaben eines Events ohne eigene Angabe gehören (oder null). */
function eventBudgetId(eventId) {
  const b = db.prepare("SELECT id FROM budgets WHERE scope = 'event' AND event_id = ? ORDER BY id LIMIT 1").get(eventId);
  return b ? b.id : null;
}

/** Falsch ist nur das Event-Budget eines anderen Events. Semesterbudgets passen immer, ebenso Ausgaben ohne Event. */
function fitsEvent(budgetId, eventId) {
  if (!budgetId || !eventId) return true;
  const b = db.prepare('SELECT scope, event_id FROM budgets WHERE id = ?').get(budgetId);
  return !b || b.scope !== 'event' || !b.event_id || b.event_id === eventId;
}

/**
 * Nach dem Erfassen oder Ändern eines Event-Budgets: Ausgaben des Events, die noch kein Budget haben, gehören dazu
 * (sonst zeigt das Budget zu viel verfügbares Geld). Ausgaben eines anderen Events gehören nicht mehr dazu.
 * Liefert die Anzahl neu zugeordneter Ausgaben.
 */
function assignEventExpenses(budgetId) {
  const b = db.prepare('SELECT id, scope, event_id FROM budgets WHERE id = ?').get(budgetId);
  if (!b || b.scope !== 'event' || !b.event_id) return 0;
  db.prepare("UPDATE transactions SET budget_id = NULL WHERE budget_id = ? AND kind = 'ausgabe' AND event_id IS NOT NULL AND event_id != ?").run(b.id, b.event_id);
  if (eventBudgetId(b.event_id) !== b.id) return 0;
  return Number(db.prepare("UPDATE transactions SET budget_id = ? WHERE event_id = ? AND kind = 'ausgabe' AND budget_id IS NULL").run(b.id, b.event_id).changes);
}

module.exports = { budgetStats, eventBudgetId, fitsEvent, assignEventExpenses };
