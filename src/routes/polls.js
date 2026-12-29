'use strict';
const express = require('express');
const path = require('node:path');
const { db, UPLOAD_DIR } = require('../db');
const { withUpload, forbidden } = require('../middleware');
const { flash, str, removeFile, CHOICE_LABELS, pollResult } = require('../helpers');

const { isTestPhase } = require('../testphase');

const router = express.Router();

const { canManageAllPolls } = require('../permissions');

function canManage(user, poll) {
  return canManageAllPolls(user) || poll.created_by === user.id;
}

function loadPoll(req, res) {
  const poll = db
    .prepare(
      `SELECT p.*, u.display_name AS creator, e.name AS event_name
       FROM polls p LEFT JOIN users u ON u.id = p.created_by LEFT JOIN events e ON e.id = p.event_id
       WHERE p.id = ?`
    )
    .get(Number(req.params.id));
  if (!poll) res.status(404).render('error', { title: 'Nicht gefunden', message: 'Abstimmung nicht gefunden.' });
  return poll;
}

router.get('/', (req, res) => {
  const polls = db
    .prepare(
      `SELECT p.*, u.display_name AS creator, e.name AS event_name,
              (SELECT COUNT(*) FROM votes v WHERE v.poll_id = p.id) AS vote_count,
              (SELECT COUNT(*) FROM votes v WHERE v.poll_id = p.id AND v.choice = 'ja') AS yes,
              (SELECT COUNT(*) FROM votes v WHERE v.poll_id = p.id AND v.choice = 'nein') AS no,
              (SELECT choice FROM votes v WHERE v.poll_id = p.id AND v.user_id = ?) AS my_choice
       FROM polls p LEFT JOIN users u ON u.id = p.created_by LEFT JOIN events e ON e.id = p.event_id
       ORDER BY (p.closed_at IS NULL) DESC, p.created_at DESC`
    )
    .all(req.user.id);
  res.render('polls/index', { title: 'Abstimmungen', polls, pollResult });
});

router.get('/neu', (req, res) => {
  const events = db.prepare('SELECT id, name, date FROM events ORDER BY date DESC').all();
  res.render('polls/form', { title: 'Neue Abstimmung', events, p: { event_id: Number(req.query.event) || null } });
});

router.post('/neu', withUpload('attachment'), (req, res) => {
  const title = str(req.body.title, 200);
  const description = str(req.body.description, 20000);
  const eventId = Number(req.body.event_id) || null;
  const anonymous = req.body.anonymous === '1' ? 1 : 0;

  const error = req.uploadError || (!title ? 'Bitte gib einen Titel an.' : null)
    || (eventId && !db.prepare('SELECT 1 FROM events WHERE id = ?').get(eventId) ? 'Event nicht gefunden.' : null);
  if (error) {
    if (req.file) removeFile(req.file.path);
    const events = db.prepare('SELECT id, name, date FROM events ORDER BY date DESC').all();
    res.locals.flash = [{ type: 'error', message: error }];
    return res.status(400).render('polls/form', {
      title: 'Neue Abstimmung', events, p: { title, description, event_id: eventId, anonymous },
    });
  }

  const info = db
    .prepare(
      `INSERT INTO polls (title, description, event_id, attachment, attachment_name, anonymous, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(title, description || null, eventId, req.file ? req.file.filename : null,
      req.file ? req.file.originalname.slice(0, 200) : null, anonymous, req.user.id);
  flash(req, 'success', 'Abstimmung eröffnet.');
  res.redirect(`/mitgliederbereich/abstimmungen/${info.lastInsertRowid}`);
});

router.get('/:id', (req, res) => {
  const poll = loadPoll(req, res);
  if (!poll) return;
  const votes = db
    .prepare(
      `SELECT v.choice, v.voted_at, u.display_name, u.id AS user_id
       FROM votes v JOIN users u ON u.id = v.user_id WHERE v.poll_id = ? ORDER BY u.display_name`
    )
    .all(poll.id);
  const counts = { ja: 0, nein: 0, enthaltung: 0 };
  for (const v of votes) counts[v.choice]++;
  const myVote = votes.find((v) => v.user_id === req.user.id);
  const notVoted = db
    .prepare(
      `SELECT display_name FROM users
       WHERE active = 1 AND account_type = 'vorstand' AND id NOT IN (SELECT user_id FROM votes WHERE poll_id = ?) ORDER BY display_name`
    )
    .all(poll.id);
  const eligible = db.prepare("SELECT COUNT(*) AS n FROM users WHERE active = 1 AND account_type = 'vorstand'").get().n;
  res.render('polls/show', {
    title: poll.title, poll, votes, counts, result: pollResult(counts.ja, counts.nein), myVote, notVoted, eligible, canManage: canManage(req.user, poll),
  });
});

router.post('/:id/stimme', (req, res) => {
  const poll = loadPoll(req, res);
  if (!poll) return;
  // Eine Stimme gibt jede Person selbst ab, auch in der Testphase (wie bei Wahlen und Unterschriften)
  if (req.impersonator) {
    flash(req, 'error', 'In der «Ansicht als …» kannst du nicht abstimmen. Beende zuerst die Ansicht.');
    return res.redirect(`/mitgliederbereich/abstimmungen/${poll.id}`);
  }
  if (poll.closed_at) {
    flash(req, 'error', 'Diese Abstimmung ist bereits geschlossen.');
    return res.redirect(`/mitgliederbereich/abstimmungen/${poll.id}`);
  }
  const choice = req.body.choice;
  if (!CHOICE_LABELS[choice]) {
    flash(req, 'error', 'Ungültige Stimme.');
    return res.redirect(`/mitgliederbereich/abstimmungen/${poll.id}`);
  }
  db.prepare(
    `INSERT INTO votes (poll_id, user_id, choice) VALUES (?, ?, ?)
     ON CONFLICT(poll_id, user_id) DO UPDATE SET choice = excluded.choice, voted_at = datetime('now')`
  ).run(poll.id, req.user.id, choice);
  flash(req, 'success', `Deine Stimme «${CHOICE_LABELS[choice]}» wurde gespeichert.`);
  res.redirect(`/mitgliederbereich/abstimmungen/${poll.id}`);
});

router.post('/:id/schliessen', (req, res) => {
  const poll = loadPoll(req, res);
  if (!poll) return;
  if (!canManage(req.user, poll)) return forbidden(res);
  db.prepare("UPDATE polls SET closed_at = datetime('now') WHERE id = ? AND closed_at IS NULL").run(poll.id);
  flash(req, 'success', 'Abstimmung geschlossen.');
  res.redirect(`/mitgliederbereich/abstimmungen/${poll.id}`);
});

router.post('/:id/oeffnen', (req, res) => {
  const poll = loadPoll(req, res);
  if (!poll) return;
  if (!canManage(req.user, poll)) return forbidden(res);
  db.prepare('UPDATE polls SET closed_at = NULL WHERE id = ?').run(poll.id);
  flash(req, 'success', 'Abstimmung wieder geöffnet.');
  res.redirect(`/mitgliederbereich/abstimmungen/${poll.id}`);
});

router.post('/:id/loeschen', (req, res) => {
  const poll = loadPoll(req, res);
  if (!poll) return;
  // Nur in der Testphase: Danach bleiben Beschlüsse des Vorstands erhalten
  if (req.user.role !== 'admin' || !isTestPhase()) return forbidden(res);
  db.prepare('DELETE FROM polls WHERE id = ?').run(poll.id);
  if (poll.attachment) removeFile(path.join(UPLOAD_DIR, poll.attachment));
  flash(req, 'success', 'Abstimmung gelöscht.');
  res.redirect('/mitgliederbereich/abstimmungen');
});

module.exports = router;
