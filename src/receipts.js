'use strict';
// Offene Quittungen (Ausgaben), die noch jemand prüfen muss.
const { db } = require('./db');
const { canReviewReceipts, canApproveReceipt } = require('./permissions');

function openReceipts() {
  return db
    .prepare(
      `SELECT t.*, s.display_name AS submitter, e.name AS event_name, e.closed_at AS event_closed_at
       FROM transactions t
       LEFT JOIN person_names s ON s.id = t.submitted_by
       LEFT JOIN events e ON e.id = t.event_id
       WHERE t.kind = 'ausgabe' AND t.status = 'offen' AND t.source IS NULL
       ORDER BY e.date DESC, s.display_name COLLATE NOCASE, t.date, t.id`
    )
    .all();
}

/** Wie viele offene Quittungen darf (und soll) diese Person prüfen? */
function countToReview(user) {
  return canReviewReceipts(user) ? openReceipts().filter((t) => canApproveReceipt(user, t)).length : 0;
}

module.exports = { openReceipts, countToReview };
