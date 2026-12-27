'use strict';
const express = require('express');
const { db, getSetting } = require('../db');
const { financeSummary } = require('../finance-summary');
const { today } = require('../helpers');
const { POSITIONS, positionsOf, canApproveEventFees, canManageMembers } = require('../permissions');
const S = require('../settlement');
const { countToReview } = require('../receipts');
const { myEvents, answerMatch } = require('../identity');
const { flash } = require('../helpers');

const router = express.Router();

// «Warst du das?» bei Anmeldungen, die über den Namen erkannt wurden
router.post('/anmeldung/:gid/:antwort', (req, res) => {
  const yes = req.params.antwort === 'ja';
  if (!yes && req.params.antwort !== 'nein') return res.redirect('/mitgliederbereich');
  const ok = answerMatch(req.user, Number(req.params.gid), yes);
  flash(req, ok ? 'success' : 'error', !ok ? 'Diese Anmeldung gibt es nicht mehr oder sie ist schon beantwortet.'
    : yes ? 'Danke! Die Anmeldung gehört jetzt zu deinem Konto.' : 'Danke für den Hinweis. Der Vorstand sieht, dass du das nicht warst.');
  res.redirect('/mitgliederbereich#anlaesse');
});

router.get('/', (req, res) => {
  if (req.user.account_type === 'schule') return res.redirect('/mitgliederbereich/schule');
  // Vereinsmitglieder sehen nur ihre eigenen Quittungen und Rückerstattungen
  if (req.user.account_type === 'mitglied') {
    const receipts = db
      .prepare(
        `SELECT id, description, amount_cents, date, status, paid_by, refund_by, reimbursed_at, review_comment
         FROM transactions WHERE submitted_by = ? ORDER BY created_at DESC`
      )
      .all(req.user.id);
    return res.render('member-home', {
      title: 'Übersicht',
      clubName: getSetting('club_name', 'Alumni Academic Gateway'),
      receipts,
      my: myEvents(req.user),
      mySettlements: S.settlementsForUser(req.user.id),
      openSum: receipts.filter((t) => t.status === 'genehmigt' && !t.reimbursed_at).reduce((s, t) => s + t.amount_cents, 0),
    });
  }

  const openPolls = db
    .prepare(
      `SELECT p.id, p.title, p.created_at,
              (SELECT choice FROM votes v WHERE v.poll_id = p.id AND v.user_id = ?) AS my_choice,
              (SELECT COUNT(*) FROM votes v WHERE v.poll_id = p.id) AS vote_count
       FROM polls p WHERE p.closed_at IS NULL ORDER BY p.created_at DESC`
    )
    .all(req.user.id);

  const upcomingEvents = db
    .prepare(
      `SELECT e.*, (SELECT COUNT(*) FROM guests g WHERE g.event_id = e.id) AS guest_count,
              (SELECT COUNT(*) FROM guests g WHERE g.event_id = e.id AND g.checked_in_at IS NOT NULL) AS present_count
       FROM events e WHERE e.date >= ? ORDER BY e.date ASC LIMIT 5`
    )
    .all(today());

  const myReceipts = db
    .prepare(
      `SELECT id, description, amount_cents, date, status, reimburse, reimbursed_at
       FROM transactions WHERE submitted_by = ? ORDER BY created_at DESC LIMIT 5`
    )
    .all(req.user.id);

  const activeUsers = db.prepare("SELECT COUNT(*) AS n FROM users WHERE active = 1 AND account_type = 'vorstand'").get().n;

  // Vorstand nach Ämtern (in der festgelegten Reihenfolge), unbesetzte Ämter sichtbar
  const holders = db.prepare('SELECT display_name, email, position FROM users WHERE active = 1 AND position IS NOT NULL').all();
  const board = Object.keys(POSITIONS).map((key) => ({
    key, label: POSITIONS[key], holder: holders.find((h) => positionsOf(h).includes(key)) || null,
  }));

  res.render('dashboard', {
    title: 'Übersicht',
    clubName: getSetting('club_name', 'Alumni Academic Gateway'),
    finance: financeSummary(),
    openPolls,
    upcomingEvents,
    myReceipts,
    activeUsers,
    board,
    mySettlements: S.settlementsForUser(req.user.id),
    toReview: countToReview(req.user),
    my: myEvents(req.user),
    newApplications: canManageMembers(req.user)
      ? db.prepare("SELECT COUNT(*) AS n FROM applications WHERE status = 'neu'").get().n : 0,
    // Teilnahmebeiträge, die auf Genehmigung durch das Präsidium warten
    pendingFees: canApproveEventFees(req.user)
      ? db.prepare(
        `SELECT t.id, t.amount_cents, e.id AS event_id, e.name AS event_name
         FROM transactions t JOIN events e ON e.id = t.event_id
         WHERE t.source LIKE 'eventfees:%' AND t.status = 'offen' ORDER BY e.date DESC`
      ).all()
      : [],
    // Abrechnungen, die auf meine Freigabe oder Überweisung warten
    todoSettlements: S.pendingSettlements().filter((s) =>
      // (wer die eine Freigabe schon gegeben hat, darf die andere nicht geben)
      (!s.approved_praes_at && S.canApprovePraesidium(req.user) && s.approved_quaestor_by !== req.user.id) ||
      (!s.approved_quaestor_at && S.canApproveQuaestor(req.user) && s.approved_praes_by !== req.user.id) ||
      (s.approved_praes_at && s.approved_quaestor_at && s.open_payouts > 0 && S.canFinance(req.user))),
  });
});

module.exports = router;
