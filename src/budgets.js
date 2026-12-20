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

module.exports = { budgetStats };
