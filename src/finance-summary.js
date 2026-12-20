'use strict';
const { db, getSetting } = require('./db');

/**
 * Kassenstand des Vereins: Anfangsbestand + genehmigte Einnahmen − genehmigte Ausgaben.
 * Rechnungen, welche die Schule direkt bezahlt (paid_by = 'schule'), berühren das Vereinskonto nicht
 * und werden separat ausgewiesen (sie zählen aber beim Budget der Schule).
 */
function financeSummary() {
  const opening = Number(getSetting('opening_balance_cents', '0')) || 0;
  const openingDate = getSetting('opening_balance_date', '');
  const row = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN kind = 'einnahme' AND status = 'genehmigt' THEN amount_cents END), 0) AS income,
         COALESCE(SUM(CASE WHEN kind = 'ausgabe'  AND status = 'genehmigt' AND COALESCE(paid_by, '') != 'schule' THEN amount_cents END), 0) AS expenses,
         COALESCE(SUM(CASE WHEN status = 'offen' AND kind = 'ausgabe' THEN amount_cents END), 0) AS pending,
         COUNT(CASE WHEN status = 'offen' AND kind = 'ausgabe' THEN 1 END) AS pending_count,
         COALESCE(SUM(CASE WHEN status = 'offen' AND source LIKE 'eventfees:%' THEN amount_cents END), 0) AS fees_pending,
         COUNT(CASE WHEN status = 'offen' AND source LIKE 'eventfees:%' THEN 1 END) AS fees_pending_count,
         COALESCE(SUM(CASE WHEN status = 'genehmigt' AND paid_by = 'privat' AND reimbursed_at IS NULL THEN amount_cents END), 0) AS to_reimburse,
         COUNT(CASE WHEN status = 'genehmigt' AND paid_by = 'privat' AND reimbursed_at IS NULL THEN 1 END) AS to_reimburse_count,
         COALESCE(SUM(CASE WHEN kind = 'ausgabe' AND status = 'genehmigt' AND paid_by = 'schule' THEN amount_cents END), 0) AS school_paid,
         COALESCE(SUM(CASE WHEN kind = 'ausgabe' AND status = 'genehmigt' AND paid_by = 'schule' AND reimbursed_at IS NULL THEN amount_cents END), 0) AS school_open,
         COUNT(CASE WHEN kind = 'ausgabe' AND status = 'genehmigt' AND paid_by = 'schule' AND reimbursed_at IS NULL THEN 1 END) AS school_open_count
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
    feesPending: row.fees_pending,
    feesPendingCount: row.fees_pending_count,
    toReimburse: row.to_reimburse,
    toReimburseCount: row.to_reimburse_count,
    schoolPaid: row.school_paid,
    schoolOpen: row.school_open,
    schoolOpenCount: row.school_open_count,
  };
}

module.exports = { financeSummary };
