'use strict';
// Posteingang: Nachrichten aus dem Kontaktformular der öffentlichen Website. Sichtbar für den ganzen Vorstand.
// Antworten gehen per E-Mail über das Vereinspostfach (siehe src/mail.js) und bleiben hier gespeichert.
const crypto = require('node:crypto');
const express = require('express');
const { db, getSetting } = require('../db');
const { forbidden } = require('../middleware');
const { canManageAllPolls } = require('../permissions');
const { flash, str, fmtDateTime, isStale } = require('../helpers');
const { isEmail, mailSettings, mailReady, newMailId, sendMail, mailError } = require('../mail');
const { checkInbox, inboxState, splitQuote } = require('../inbox');

const router = express.Router();
// Löschen: Präsidium und Admin
const canDelete = canManageAllPolls;

// Nur der Vorstand liest und beantwortet Nachrichten
router.use((req, res, next) => (req.user.account_type === 'vorstand' ? next() : forbidden(res)));

// Beim Start noch als «sendet» vermerkt: Die Website wurde mitten im Versand beendet.
db.exec("UPDATE message_replies SET status = 'unklar' WHERE status = 'sendet'");

/** Verlauf nach der ersten Nachricht: Antworten des Vorstands und was die Person zurückschreibt, nach Zeit */
function conversation(id) {
  const out = db.prepare(
    `SELECT r.*, u.display_name AS sent_by_name FROM message_replies r LEFT JOIN users u ON u.id = r.sent_by WHERE r.message_id = ? ORDER BY r.id`
  ).all(id).map((r) => ({ ...r, at: r.created_at }));
  const back = db.prepare('SELECT * FROM message_incoming WHERE message_id = ? ORDER BY received_at, id').all(id)
    .map((r) => ({ ...r, ...splitQuote(r.body), incoming: true, at: r.received_at }));
  return [...out, ...back].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

router.get('/', (req, res) => {
  const all = db.prepare(
    'SELECT m.*, u.display_name AS done_by_name FROM messages m LEFT JOIN users u ON u.id = m.done_by ORDER BY m.created_at DESC, m.id DESC'
  ).all().map((m) => ({ ...m, replies: conversation(m.id), canReply: mailReady() && isEmail(m.email) }));
  res.render('messages/index', {
    title: 'Nachrichten', canDelete: canDelete(req.user), mail: mailSettings(), mailReady: mailReady(), inbox: inboxState(),
    open: all.filter((m) => !m.done_at), done: all.filter((m) => m.done_at).slice(0, 200),
  });
});

// Postfach sofort abrufen (sonst alle paar Minuten automatisch)
router.post('/abrufen', async (req, res) => {
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM message_incoming').get().n;
  const before = count();
  const error = await checkInbox();
  const n = count() - before;
  // Einen Fehler zeigt die Seite selbst an, bis das Abrufen wieder klappt
  if (!error) flash(req, 'success', (n ? `${n} neue ${n === 1 ? 'Antwort' : 'Antworten'} abgeholt.` : 'Keine neuen Antworten.'));
  res.redirect('/mitgliederbereich/nachrichten');
});

// ---------- Antworten ----------
function loadForReply(req, res) {
  const m = db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(req.params.id));
  if (!m) {
    res.status(404).render('error', { title: 'Nicht gefunden', message: 'Diese Nachricht gibt es nicht.' });
    return null;
  }
  if (!mailReady() || !isEmail(m.email)) {
    flash(req, 'error', mailReady() ? 'An diese E-Mail-Adresse kann die Website nicht antworten.' : 'Der E-Mail-Versand ist noch nicht eingerichtet.');
    res.redirect('/mitgliederbereich/nachrichten');
    return null;
  }
  return m;
}

/** Vorlage für eine neue Antwort */
function template(m, user) {
  const subject = m.subject || 'Deine Nachricht an den Alumniverein';
  return {
    subject: /^(re|aw):/i.test(subject) ? subject : `Re: ${subject}`,
    body: `Hallo ${m.name}\n\n\n\nLiebe Grüsse\n${user.display_name}\n${getSetting('club_name', 'Alumni Academic Gateway')}`,
    done: true,
  };
}

const lastIncoming = (id) => db.prepare('SELECT * FROM message_incoming WHERE message_id = ? AND auto = 0 ORDER BY received_at DESC, id DESC').get(id);

/** Zitat unter der Antwort: das Letzte, was die Person geschrieben hat */
function quote(m, last) {
  const text = last ? splitQuote(last.body).text : m.message;
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((l) => `> ${l}`).join('\n');
  return `Am ${fmtDateTime(last ? last.received_at : m.created_at)} schrieb ${m.name}:\n${lines}`;
}

// seen: wie viele Nachrichten der Verlauf hatte, als die Person ihn zuletzt vor sich hatte
function renderReply(res, m, f, seen = null) {
  const replies = conversation(m.id);
  res.render('messages/reply', {
    title: 'Antworten', m, f, replies, seen: seen ?? String(replies.length), from: mailSettings().address, token: crypto.randomUUID(),
  });
}

router.get('/:id/antworten', (req, res) => {
  const m = loadForReply(req, res);
  if (m) renderReply(res, m, template(m, req.user));
});

router.post('/:id/antworten', async (req, res) => {
  // Eine E-Mail lässt sich nicht zurückholen: nie im Namen einer anderen Person, auch nicht in der Testphase
  if (req.impersonator) {
    flash(req, 'error', 'In der «Ansicht als …» kannst du keine E-Mails verschicken. Beende zuerst die Ansicht.');
    return res.redirect('/mitgliederbereich/nachrichten');
  }
  const m = loadForReply(req, res);
  if (!m) return;
  const f = {
    subject: str(req.body.subject, 200).replace(/[\r\n]+/g, ' '),
    body: str(req.body.body, 10000).replace(/\r\n?/g, '\n'),
    done: req.body.done === '1',
  };
  const seen = str(req.body.seen, 10);
  const fail = (status, message, version = seen || null) => {
    res.locals.flash = [{ type: 'error', message }];
    res.status(status);
    renderReply(res, m, f, version);
  };
  if (!f.subject) return fail(400, 'Bitte gib einen Betreff an.');
  if (!f.body || f.body === template(m, req.user).body) return fail(400, 'Bitte schreib zuerst eine Antwort.');
  const token = str(req.body.token, 60);
  if (!token) return fail(400, 'Das Formular ist abgelaufen. Bitte sende die Antwort nochmals.');

  // Jemand anderes hat inzwischen geantwortet, oder die Person hat nochmals geschrieben: zuerst zeigen, erst beim zweiten Mal verschicken
  const sent = db.prepare('SELECT 1 FROM message_replies WHERE message_id = ? AND token = ?').get(m.id, token);
  if (!sent && isStale(req, String(conversation(m.id).length))) {
    return fail(409, 'Zu dieser Nachricht gibt es inzwischen etwas Neues (siehe Verlauf). Deine E-Mail wurde noch nicht verschickt. Schau, ob sie noch passt, und verschicke sie dann nochmals.', String(conversation(m.id).length));
  }

  const mailId = newMailId();
  const last = lastIncoming(m.id);
  // Vor dem Versand eintragen: Ein zweiter Klick mit demselben Formular verschickt nichts mehr.
  const added = db.prepare('INSERT OR IGNORE INTO message_replies (message_id, token, mail_id, subject, body, sent_by) VALUES (?, ?, ?, ?, ?, ?)')
    .run(m.id, token, mailId, f.subject, f.body, req.user.id);
  if (!added.changes) {
    flash(req, 'info', 'Diese Antwort wurde schon abgeschickt.');
    return res.redirect(`/mitgliederbereich/nachrichten#nachricht-${m.id}`);
  }
  const id = added.lastInsertRowid;
  try {
    await sendMail({ to: m.email, subject: f.subject, text: `${f.body}\n\n${quote(m, last)}\n`, mailId, inReplyTo: last && last.mail_id.startsWith('<') ? last.mail_id : undefined });
  } catch (err) {
    console.error(`[E-Mail] Antwort fehlgeschlagen: ${err.code || ''} ${err.responseCode || ''}`);
    if (err.maybeSent) {
      db.prepare("UPDATE message_replies SET status = 'unklar' WHERE id = ?").run(id);
      flash(req, 'error', 'Die Verbindung brach beim Versand ab. Es ist unklar, ob die E-Mail angekommen ist. Schau im Postfach nach, bevor du nochmals antwortest.');
      return res.redirect(`/mitgliederbereich/nachrichten#nachricht-${m.id}`);
    }
    db.prepare('DELETE FROM message_replies WHERE id = ?').run(id);
    return fail(502, `Die E-Mail wurde nicht verschickt. ${mailError(err)} Dein Text ist noch da.`);
  }
  db.prepare("UPDATE message_replies SET status = 'gesendet' WHERE id = ?").run(id);
  if (f.done) db.prepare("UPDATE messages SET done_at = datetime('now'), done_by = ? WHERE id = ? AND done_at IS NULL").run(req.user.id, m.id);
  flash(req, 'success', `Antwort an ${m.email} verschickt.`);
  res.redirect(`/mitgliederbereich/nachrichten#nachricht-${m.id}`);
});

router.post('/:id/erledigt', (req, res) => {
  const undo = req.body.undo === '1';
  db.prepare(`UPDATE messages SET done_at = ${undo ? 'NULL' : "datetime('now')"}, done_by = ? WHERE id = ?`)
    .run(undo ? null : req.user.id, Number(req.params.id));
  flash(req, 'success', undo ? 'Nachricht ist wieder offen.' : 'Nachricht als erledigt markiert.');
  res.redirect('/mitgliederbereich/nachrichten');
});

router.post('/:id/loeschen', (req, res) => {
  if (!canDelete(req.user)) return forbidden(res);
  db.prepare('DELETE FROM messages WHERE id = ?').run(Number(req.params.id));
  flash(req, 'success', 'Nachricht gelöscht.');
  res.redirect('/mitgliederbereich/nachrichten');
});

module.exports = router;
