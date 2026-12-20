'use strict';
const { db, getSetting } = require('./db');

/** Aktueller Kassenstand: Anfangsbestand + genehmigte Einnahmen - genehmigte Ausgaben. */
function financeSummary() {
  const opening = Number(getSetting('opening_balance_cents', '0')) || 0;
  const openingDate = getSetting('opening_balance_date', '');
  const row = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN kind = 'einnahme' AND status = 'genehmigt' THEN amount_cents END), 0) AS income,
         COALESCE(SUM(CASE WHEN kind = 'ausgabe'  AND status = 'genehmigt' THEN amount_cents END), 0) AS expenses,
         COALESCE(SUM(CASE WHEN status = 'offen' THEN amount_cents END), 0) AS pending,
         COUNT(CASE WHEN status = 'offen' THEN 1 END) AS pending_count,
         COALESCE(SUM(CASE WHEN status = 'genehmigt' AND reimburse = 1 AND reimbursed_at IS NULL THEN amount_cents END), 0) AS to_reimburse,
         COUNT(CASE WHEN status = 'genehmigt' AND reimburse = 1 AND reimbursed_at IS NULL THEN 1 END) AS to_reimburse_count
       FROM transactions
       WHERE (? = '' OR date >= ?)`
    )
    .get(openingDate, openingDate);
  return {
    opening,
    openingDate,
    income: row.income,
    expenses: row.expenses,
    balance: opening + row.income - row.expenses,
    pending: row.pending,
    pendingCount: row.pending_count,
    toReimburse: row.to_reimburse,
    toReimburseCount: row.to_reimburse_count,
  };
}

module.exports = { financeSummary };
