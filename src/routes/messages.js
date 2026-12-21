'use strict';
// Posteingang: Nachrichten aus dem Kontaktformular der öffentlichen Website. Sichtbar für den ganzen Vorstand.
const express = require('express');
const { db } = require('../db');
const { forbidden } = require('../middleware');
const { canManageAllPolls } = require('../permissions');
const { flash } = require('../helpers');

const router = express.Router();
// Löschen: Präsidium und Admin
const canDelete = canManageAllPolls;

router.get('/', (req, res) => {
  const all = db.prepare(
    'SELECT m.*, u.display_name AS done_by_name FROM messages m LEFT JOIN users u ON u.id = m.done_by ORDER BY m.created_at DESC, m.id DESC'
  ).all();
  res.render('messages/index', {
    title: 'Nachrichten', canDelete: canDelete(req.user),
    open: all.filter((m) => !m.done_at), done: all.filter((m) => m.done_at).slice(0, 200),
  });
});

router.post('/:id/erledigt', (req, res) => {
  const undo = req.body.undo === '1';
  db.prepare(`UPDATE messages SET done_at = ${undo ? 'NULL' : "datetime('now')"}, done_by = ? WHERE id = ?`)
    .run(undo ? null : req.user.id, Number(req.params.id));
  flash(req, 'success', undo ? 'Nachricht ist wieder offen.' : 'Nachricht als erledigt markiert.');
  res.redirect('/nachrichten');
});

router.post('/:id/loeschen', (req, res) => {
  if (!canDelete(req.user)) return forbidden(res);
  db.prepare('DELETE FROM messages WHERE id = ?').run(Number(req.params.id));
  flash(req, 'success', 'Nachricht gelöscht.');
  res.redirect('/nachrichten');
});

module.exports = router;
