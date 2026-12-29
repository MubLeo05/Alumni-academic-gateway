'use strict';
/*
 * Event-Abrechnung
 *  1. Präsidentin oder Admin schliesst das Event ab. Dabei wird pro Person zusammengezählt,
 *     was sie für das Event privat ausgelegt hat und der VEREIN zurückzahlt (genehmigte Ausgaben,
 *     Zahlungsart «privat», Rückerstattung durch den Verein). Was die Schule zurückzahlt, läuft nicht hier.
 *  2. Freigabe durch das Präsidium (Präsidentin oder Vize-Präsident) UND durch den Quästor.
 *     Dieselbe Person kann nicht beide Freigaben geben (Vier-Augen-Prinzip).
 *     Bei der Freigabe wird elektronisch unterschrieben (siehe src/signatures.js).
 *  3. Erst danach markiert der Quästor die Überweisungen als «überwiesen».
 *  4. Jede Person bestätigt selbst, dass sie das Geld erhalten hat.
 */
const { db, tx } = require('./db');
const { isAdmin, hasPosition, canFinance } = require('./permissions');
const { clearSignatures } = require('./signatures');

const canCloseEvent = (u) => isAdmin(u) || hasPosition(u, 'praesidentin');
const canApprovePraesidium = (u) => isAdmin(u) || hasPosition(u, 'praesidentin', 'vizepraesident');
const canApproveQuaestor = (u) => isAdmin(u) || hasPosition(u, 'quaestor');

/** Was jede Person aktuell zugute hat (Vorschau vor dem Abschluss). */
function previewSettlement(eventId) {
  return db
    .prepare(
      `SELECT t.submitted_by AS user_id, u.display_name, SUM(t.amount_cents) AS amount_cents, COUNT(*) AS receipts
       FROM transactions t LEFT JOIN person_names u ON u.id = t.submitted_by
       WHERE t.event_id = ? AND t.kind = 'ausgabe' AND t.status = 'genehmigt' AND t.paid_by = 'privat'
         AND COALESCE(t.refund_by, 'verein') = 'verein' AND t.reimbursed_at IS NULL
       GROUP BY t.submitted_by ORDER BY u.display_name`
    )
    .all(eventId);
}

/**
 * Private Auslagen, die NICHT in der Event-Abrechnung stehen: was die Schule zurückzahlt, und was der Verein schon
 * direkt überwiesen hat. Damit die Abrechnung nicht behauptet, niemand habe etwas ausgelegt.
 */
function outsideSettlement(eventId) {
  return db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN t.refund_by = 'schule' THEN t.amount_cents END), 0) AS school,
              COALESCE(SUM(CASE WHEN t.refund_by = 'schule' AND t.reimbursed_at IS NULL THEN t.amount_cents END), 0) AS schoolOpen,
              COALESCE(SUM(CASE WHEN COALESCE(t.refund_by, 'verein') = 'verein' AND t.reimbursed_at IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM event_settlements s WHERE s.event_id = t.event_id AND s.user_id = t.submitted_by AND s.paid_out_at = t.reimbursed_at)
                THEN t.amount_cents END), 0) AS clubDone
       FROM transactions t
       WHERE t.event_id = ? AND t.kind = 'ausgabe' AND t.status = 'genehmigt' AND t.paid_by = 'privat'`
    )
    .get(eventId);
}

/**
 * Steckt diese Auslage in der Abrechnung eines abgeschlossenen Events? Der Betrag pro Person steht dort seit dem Abschluss fest.
 * Solche Quittungen dürfen nicht mehr abgelehnt, gelöscht oder verschoben werden, sonst würde zu viel oder zu wenig überwiesen.
 */
const isSettled = (t) => !!t.event_closed_at && t.kind === 'ausgabe' && t.status === 'genehmigt' && t.paid_by === 'privat' && (t.refund_by || 'verein') === 'verein';

function openReceiptsCount(eventId) {
  return db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE event_id = ? AND kind = 'ausgabe' AND status = 'offen'").get(eventId).n;
}

/** Einnahmen, die noch niemand genehmigt hat (Teilnahmebeiträge): Sie würden in der Abrechnung fehlen. */
function openIncome(eventId) {
  return db.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS s FROM transactions WHERE event_id = ? AND kind = 'einnahme' AND status = 'offen'").get(eventId).s;
}

function settlementRows(eventId) {
  return db
    .prepare(
      `SELECT s.*, u.display_name, p.display_name AS paid_out_by_name
       FROM event_settlements s JOIN person_names u ON u.id = s.user_id LEFT JOIN person_names p ON p.id = s.paid_out_by
       WHERE s.event_id = ? ORDER BY u.display_name`
    )
    .all(eventId);
}

function approvalState(e) {
  return {
    praesidium: e.approved_praes_at ? { at: e.approved_praes_at, by: e.approved_praes_name } : null,
    quaestor: e.approved_quaestor_at ? { at: e.approved_quaestor_at, by: e.approved_quaestor_name } : null,
    complete: !!(e.approved_praes_at && e.approved_quaestor_at),
  };
}

function closeEvent(eventId, userId) {
  tx(() => {
    db.prepare('DELETE FROM event_settlements WHERE event_id = ?').run(eventId);
    clearSignatures(eventId);
    const insert = db.prepare('INSERT INTO event_settlements (event_id, user_id, amount_cents) VALUES (?, ?, ?)');
    for (const p of previewSettlement(eventId)) if (p.user_id) insert.run(eventId, p.user_id, p.amount_cents);
    db.prepare(
      `UPDATE events SET closed_at = datetime('now'), closed_by = ?,
         approved_praes_by = NULL, approved_praes_at = NULL, approved_quaestor_by = NULL, approved_quaestor_at = NULL, approvals_reset_at = NULL
       WHERE id = ?`
    ).run(userId, eventId);
  });
}

function reopenEvent(eventId) {
  tx(() => {
    db.prepare('DELETE FROM event_settlements WHERE event_id = ?').run(eventId);
    clearSignatures(eventId);
    db.prepare(
      `UPDATE events SET closed_at = NULL, closed_by = NULL,
         approved_praes_by = NULL, approved_praes_at = NULL, approved_quaestor_by = NULL, approved_quaestor_at = NULL, approvals_reset_at = NULL
       WHERE id = ?`
    ).run(eventId);
  });
}

/** Überweisung an eine Person: Abrechnung + zugehörige Belege als erledigt markieren. Liefert false, wenn sie schon markiert war. */
function markPaidOut(eventId, userId, byUserId) {
  return tx(() => {
    const r = db.prepare("UPDATE event_settlements SET paid_out_at = datetime('now'), paid_out_by = ? WHERE event_id = ? AND user_id = ? AND paid_out_at IS NULL")
      .run(byUserId, eventId, userId);
    // Nicht nochmals: Abrechnung und Belege müssen denselben Zeitpunkt haben, sonst findet «zurücksetzen» die Belege nicht mehr
    if (!r.changes) return false;
    const at = db.prepare('SELECT paid_out_at FROM event_settlements WHERE event_id = ? AND user_id = ?').get(eventId, userId).paid_out_at;
    db.prepare(
      `UPDATE transactions SET reimbursed_at = ?
       WHERE event_id = ? AND submitted_by = ? AND kind = 'ausgabe' AND status = 'genehmigt'
         AND paid_by = 'privat' AND COALESCE(refund_by, 'verein') = 'verein' AND reimbursed_at IS NULL`
    ).run(at, eventId, userId);
    return true;
  });
}

function undoPaidOut(eventId, userId) {
  tx(() => {
    const s = db.prepare('SELECT paid_out_at FROM event_settlements WHERE event_id = ? AND user_id = ?').get(eventId, userId);
    if (!s || !s.paid_out_at) return;
    db.prepare(
      `UPDATE transactions SET reimbursed_at = NULL
       WHERE event_id = ? AND submitted_by = ? AND paid_by = 'privat' AND reimbursed_at = ?`
    ).run(eventId, userId, s.paid_out_at);
    db.prepare('UPDATE event_settlements SET paid_out_at = NULL, paid_out_by = NULL WHERE event_id = ? AND user_id = ?').run(eventId, userId);
  });
}

/** Rückerstattungen einer Person über alle Events (für die Übersicht). */
function settlementsForUser(userId) {
  return db
    .prepare(
      `SELECT s.*, e.name AS event_name, e.date AS event_date,
              (e.approved_praes_at IS NOT NULL AND e.approved_quaestor_at IS NOT NULL) AS approved
       FROM event_settlements s JOIN events e ON e.id = s.event_id
       WHERE s.user_id = ? AND s.confirmed_at IS NULL ORDER BY e.date DESC`
    )
    .all(userId);
}

/** Offene Abrechnungen für Quästor/Präsidium. */
function pendingSettlements() {
  return db
    .prepare(
      `SELECT e.id, e.name, e.date, e.approved_praes_at, e.approved_quaestor_at, e.approved_praes_by, e.approved_quaestor_by,
              COUNT(s.user_id) AS persons, COALESCE(SUM(s.amount_cents), 0) AS total,
              COUNT(CASE WHEN s.paid_out_at IS NULL THEN 1 END) AS open_payouts
       FROM events e LEFT JOIN event_settlements s ON s.event_id = e.id
       WHERE e.closed_at IS NOT NULL
       GROUP BY e.id
       HAVING e.approved_praes_at IS NULL OR e.approved_quaestor_at IS NULL OR open_payouts > 0
       ORDER BY e.date DESC`
    )
    .all();
}

module.exports = {
  canCloseEvent, canApprovePraesidium, canApproveQuaestor, canFinance,
  previewSettlement, outsideSettlement, isSettled, openReceiptsCount, openIncome, settlementRows, approvalState,
  closeEvent, reopenEvent, markPaidOut, undoPaidOut, settlementsForUser, pendingSettlements,
};
