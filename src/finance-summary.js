'use strict';
const { db, getSetting } = require('./db');

/*
 * Wer trägt eine Ausgabe am Ende?
 *  - Vereinskonto: paid_by = 'verein', oder privat ausgelegt und vom Verein zurückerstattet
 *  - Schule:       paid_by = 'schule' (Rechnung direkt an die Schule), oder privat ausgelegt und
 *                  von der Schule zurückerstattet (refund_by = 'schule')
 * Was die Schule trägt, berührt das Vereinskonto nicht (zählt aber beim Budget der Schule).
 */
const SCHOOL_BORNE = "(paid_by = 'schule' OR (paid_by = 'privat' AND refund_by = 'schule'))";

/** Kassenstand des Vereins: Anfangsbestand + genehmigte Einnahmen − genehmigte Ausgaben, die der Verein trägt. */
function financeSummary() {
  const opening = Number(getSetting('opening_balance_cents', '0')) || 0;
  const openingDate = getSetting('opening_balance_date', '');
  const row = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN kind = 'einnahme' AND status = 'genehmigt' THEN amount_cents END), 0) AS income,
         COALESCE(SUM(CASE WHEN kind = 'ausgabe'  AND status = 'genehmigt' AND NOT ${SCHOOL_BORNE} THEN amount_cents END), 0) AS expenses,
         COALESCE(SUM(CASE WHEN status = 'offen' AND kind = 'ausgabe' THEN amount_cents END), 0) AS pending,
         COUNT(CASE WHEN status = 'offen' AND kind = 'ausgabe' THEN 1 END) AS pending_count,
         COALESCE(SUM(CASE WHEN status = 'offen' AND source LIKE 'eventfees:%' THEN amount_cents END), 0) AS fees_pending,
         COUNT(CASE WHEN status = 'offen' AND source LIKE 'eventfees:%' THEN 1 END) AS fees_pending_count,
         COALESCE(SUM(CASE WHEN status = 'genehmigt' AND paid_by = 'privat' AND COALESCE(refund_by, 'verein') = 'verein' AND reimbursed_at IS NULL THEN amount_cents END), 0) AS to_reimburse,
         COUNT(CASE WHEN status = 'genehmigt' AND paid_by = 'privat' AND COALESCE(refund_by, 'verein') = 'verein' AND reimbursed_at IS NULL THEN 1 END) AS to_reimburse_count,
         COALESCE(SUM(CASE WHEN kind = 'ausgabe' AND status = 'genehmigt' AND ${SCHOOL_BORNE} THEN amount_cents END), 0) AS school_paid,
         COALESCE(SUM(CASE WHEN kind = 'ausgabe' AND status = 'genehmigt' AND ${SCHOOL_BORNE} AND reimbursed_at IS NULL THEN amount_cents END), 0) AS school_open,
         COUNT(CASE WHEN kind = 'ausgabe' AND status = 'genehmigt' AND ${SCHOOL_BORNE} AND reimbursed_at IS NULL THEN 1 END) AS school_open_count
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

module.exports = { financeSummary, SCHOOL_BORNE };
