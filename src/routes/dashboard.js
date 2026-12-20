'use strict';
const express = require('express');
const { db, getSetting } = require('../db');
const { financeSummary } = require('../finance-summary');
const { today } = require('../helpers');
const { POSITIONS, positionsOf } = require('../permissions');

const router = express.Router();

router.get('/', (req, res) => {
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

  const activeUsers = db.prepare('SELECT COUNT(*) AS n FROM users WHERE active = 1').get().n;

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
  });
});

module.exports = router;
