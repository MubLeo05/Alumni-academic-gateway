'use strict';
const express = require('express');
const path = require('node:path');
const { db, getSetting, UPLOAD_DIR } = require('../db');
const { withUpload, forbidden } = require('../middleware');
const { financeSummary } = require('../finance-summary');
const {
  flash, str, parseAmount, isIsoDate, today, removeFile, toCsv, centsToInput, fmtDate, STATUS_LABELS,
} = require('../helpers');

const router = express.Router();

const isFinance = (user) => ['admin', 'kassier'].includes(user.role);

function categories() {
  return getSetting('categories', 'Event, Material, Verpflegung, Raummiete, Werbung, Mitgliederbeiträge, Sponsoring, Spesen, Diverses')
    .split(',').map((c) => c.trim()).filter(Boolean);
}

function formData() {
  return {
    categories: categories(),
    events: db.prepare('SELECT id, name, date FROM events ORDER BY date DESC').all(),
  };
}

function loadTx(req, res) {
  const t = db
    .prepare(
      `SELECT t.*, s.display_name AS submitter, r.display_name AS reviewer, e.name AS event_name
       FROM transactions t
       LEFT JOIN users s ON s.id = t.submitted_by
       LEFT JOIN users r ON r.id = t.reviewed_by
       LEFT JOIN events e ON e.id = t.event_id
       WHERE t.id = ?`
    )
    .get(Number(req.params.id));
  if (!t) res.status(404).render('error', { title: 'Nicht gefunden', message: 'Buchung nicht gefunden.' });
  return t;
}

function listFilters(q) {
  const where = [];
  const params = [];
  const year = /^\d{4}$/.test(q.jahr || '') ? q.jahr : '';
  const status = STATUS_LABELS[q.status] ? q.status : '';
  const kind = ['einnahme', 'ausgabe'].includes(q.art) ? q.art : '';
  if (year) { where.push("substr(t.date, 1, 4) = ?"); params.push(year); }
  if (status) { where.push('t.status = ?'); params.push(status); }
  if (kind) { where.push('t.kind = ?'); params.push(kind); }
  return { sql: where.length ? 'WHERE ' + where.join(' AND ') : '', params, filters: { jahr: year, status, art: kind } };
}

const LIST_SQL = `SELECT t.*, s.display_name AS submitter, e.name AS event_name
  FROM transactions t LEFT JOIN users s ON s.id = t.submitted_by LEFT JOIN events e ON e.id = t.event_id`;

router.get('/', (req, res) => {
  const { sql, params, filters } = listFilters(req.query);
  const transactions = db.prepare(`${LIST_SQL} ${sql} ORDER BY t.date DESC, t.id DESC`).all(...params);
  const years = db.prepare("SELECT DISTINCT substr(date, 1, 4) AS y FROM transactions ORDER BY y DESC").all().map((r) => r.y);
  const byCategory = db
    .prepare(
      `SELECT COALESCE(category, 'Ohne Kategorie') AS category,
              SUM(CASE WHEN kind = 'einnahme' THEN amount_cents ELSE 0 END) AS income,
              SUM(CASE WHEN kind = 'ausgabe' THEN amount_cents ELSE 0 END) AS expenses
       FROM transactions t WHERE status = 'genehmigt' ${filters.jahr ? "AND substr(date, 1, 4) = ?" : ''}
       GROUP BY 1 ORDER BY expenses DESC, income DESC`
    )
    .all(...(filters.jahr ? [filters.jahr] : []));
  res.render('finance/index', {
    title: 'Finanzen', summary: financeSummary(), transactions, years, filters, byCategory,
  });
});

router.get('/export.csv', (req, res) => {
  const { sql, params } = listFilters(req.query);
  const rows = db.prepare(`${LIST_SQL} ${sql} ORDER BY t.date, t.id`).all(...params);
  const csv = toCsv(
    ['Datum', 'Art', 'Betrag CHF', 'Beschreibung', 'Kategorie', 'Event', 'Status', 'Eingereicht von', 'Rückerstattung', 'Erstattet am'],
    rows.map((t) => [
      fmtDate(t.date), t.kind === 'einnahme' ? 'Einnahme' : 'Ausgabe', centsToInput(t.amount_cents), t.description,
      t.category || '', t.event_name || '', STATUS_LABELS[t.status], t.submitter || '',
      t.reimburse ? 'ja' : 'nein', t.reimbursed_at ? t.reimbursed_at.slice(0, 10) : '',
    ])
  );
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="finanzen-${today()}.csv"`);
  res.send(csv);
});

// ---------- Neue Quittung / Buchung ----------
router.get('/neu', (req, res) => {
  res.render('finance/form', {
    title: isFinance(req.user) ? 'Neue Buchung' : 'Quittung einreichen',
    t: { kind: 'ausgabe', date: today(), event_id: Number(req.query.event) || null, reimburse: 0 },
    isNew: true,
    ...formData(),
  });
});

function readForm(req, existing) {
  const fin = isFinance(req.user);
  const t = {
    kind: fin && req.body.kind === 'einnahme' ? 'einnahme' : 'ausgabe',
    amount: str(req.body.amount, 30),
    amount_cents: parseAmount(str(req.body.amount, 30)),
    date: str(req.body.date, 10),
    description: str(req.body.description, 500),
    category: str(req.body.category, 100),
    event_id: Number(req.body.event_id) || null,
    reimburse: req.body.reimburse === '1' ? 1 : 0,
    approve: fin && req.body.approve === '1',
  };
  if (existing && !fin) t.kind = existing.kind;
  let error = req.uploadError || null;
  if (!error && !t.amount_cents) error = 'Bitte gib einen gültigen Betrag ein (z.B. 42.50).';
  if (!error && !isIsoDate(t.date)) error = 'Bitte gib ein gültiges Datum ein.';
  if (!error && !t.description) error = 'Bitte beschreibe, wofür das Geld war.';
  if (!error && t.category && !categories().includes(t.category)) t.category = '';
  if (!error && t.event_id && !db.prepare('SELECT 1 FROM events WHERE id = ?').get(t.event_id)) t.event_id = null;
  // Mitglieder müssen für Ausgaben immer einen Beleg hochladen.
  if (!error && !fin && !req.file && !(existing && existing.receipt_file)) error = 'Bitte lade die Quittung (Foto oder PDF) hoch.';
  return { t, error };
}

router.post('/neu', withUpload('receipt'), (req, res) => {
  const { t, error } = readForm(req, null);
  if (error) {
    if (req.file) removeFile(req.file.path);
    res.locals.flash = [{ type: 'error', message: error }];
    return res.status(400).render('finance/form', {
      title: isFinance(req.user) ? 'Neue Buchung' : 'Quittung einreichen', t, isNew: true, ...formData(),
    });
  }
  const info = db
    .prepare(
      `INSERT INTO transactions (kind, amount_cents, date, description, category, event_id, receipt_file, receipt_name,
                                 status, reimburse, submitted_by, reviewed_by, reviewed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${t.approve ? "datetime('now')" : 'NULL'})`
    )
    .run(
      t.kind, t.amount_cents, t.date, t.description, t.category || null, t.event_id,
      req.file ? req.file.filename : null, req.file ? req.file.originalname.slice(0, 200) : null,
      t.approve ? 'genehmigt' : 'offen', t.kind === 'ausgabe' ? t.reimburse : 0, req.user.id,
      t.approve ? req.user.id : null
    );
  flash(req, 'success', t.approve ? 'Buchung erfasst.' : 'Quittung eingereicht. Sie wird von der Kassierin/dem Kassier geprüft.');
  res.redirect(`/finanzen/${info.lastInsertRowid}`);
});

// ---------- Detail / Bearbeiten ----------
router.get('/:id', (req, res) => {
  const t = loadTx(req, res);
  if (!t) return;
  res.render('finance/show', {
    title: t.description, t,
    canEdit: isFinance(req.user) || (t.submitted_by === req.user.id && t.status === 'offen'),
    canDelete: req.user.role === 'admin' || (t.submitted_by === req.user.id && t.status === 'offen'),
  });
});

function canEdit(user, t) {
  return isFinance(user) || (t.submitted_by === user.id && t.status === 'offen');
}

router.get('/:id/bearbeiten', (req, res) => {
  const t = loadTx(req, res);
  if (!t) return;
  if (!canEdit(req.user, t)) return forbidden(res);
  res.render('finance/form', {
    title: 'Buchung bearbeiten', t: { ...t, amount: centsToInput(t.amount_cents) }, isNew: false, ...formData(),
  });
});

router.post('/:id/bearbeiten', withUpload('receipt'), (req, res) => {
  const existing = loadTx(req, res);
  if (!existing) { if (req.file) removeFile(req.file.path); return; }
  if (!canEdit(req.user, existing)) { if (req.file) removeFile(req.file.path); return forbidden(res); }
  const { t, error } = readForm(req, existing);
  if (error) {
    if (req.file) removeFile(req.file.path);
    res.locals.flash = [{ type: 'error', message: error }];
    return res.status(400).render('finance/form', {
      title: 'Buchung bearbeiten', t: { ...existing, ...t }, isNew: false, ...formData(),
    });
  }
  db.prepare(
    `UPDATE transactions SET kind = ?, amount_cents = ?, date = ?, description = ?, category = ?, event_id = ?,
       reimburse = ?, receipt_file = ?, receipt_name = ? WHERE id = ?`
  ).run(
    t.kind, t.amount_cents, t.date, t.description, t.category || null, t.event_id,
    t.kind === 'ausgabe' ? t.reimburse : 0,
    req.file ? req.file.filename : existing.receipt_file,
    req.file ? req.file.originalname.slice(0, 200) : existing.receipt_name,
    existing.id
  );
  if (req.file && existing.receipt_file) removeFile(path.join(UPLOAD_DIR, existing.receipt_file));
  flash(req, 'success', 'Buchung gespeichert.');
  res.redirect(`/finanzen/${existing.id}`);
});

// ---------- Prüfen (Kassier/Admin) ----------
router.post('/:id/pruefen', (req, res) => {
  if (!isFinance(req.user)) return forbidden(res);
  const t = loadTx(req, res);
  if (!t) return;
  const status = { genehmigen: 'genehmigt', ablehnen: 'abgelehnt', zuruecksetzen: 'offen' }[req.body.action];
  if (!status) {
    flash(req, 'error', 'Ungültige Aktion.');
    return res.redirect(`/finanzen/${t.id}`);
  }
  const comment = str(req.body.comment, 1000);
  if (status === 'abgelehnt' && !comment) {
    flash(req, 'error', 'Bitte gib beim Ablehnen einen Grund an.');
    return res.redirect(`/finanzen/${t.id}`);
  }
  db.prepare(
    `UPDATE transactions SET status = ?, review_comment = ?,
       reviewed_by = ${status === 'offen' ? 'NULL' : '?'}, reviewed_at = ${status === 'offen' ? 'NULL' : "datetime('now')"}
     WHERE id = ?`
  ).run(...(status === 'offen' ? [status, comment || null, t.id] : [status, comment || null, req.user.id, t.id]));
  flash(req, 'success', `Buchung ist jetzt «${STATUS_LABELS[status]}».`);
  res.redirect(`/finanzen/${t.id}`);
});

router.post('/:id/erstattet', (req, res) => {
  if (!isFinance(req.user)) return forbidden(res);
  const t = loadTx(req, res);
  if (!t) return;
  const undo = req.body.undo === '1';
  db.prepare(`UPDATE transactions SET reimbursed_at = ${undo ? 'NULL' : "datetime('now')"} WHERE id = ?`).run(t.id);
  flash(req, 'success', undo ? 'Rückerstattung zurückgesetzt.' : 'Als zurückerstattet markiert.');
  res.redirect(`/finanzen/${t.id}`);
});

router.post('/:id/loeschen', (req, res) => {
  const t = loadTx(req, res);
  if (!t) return;
  if (!(req.user.role === 'admin' || (t.submitted_by === req.user.id && t.status === 'offen'))) return forbidden(res);
  db.prepare('DELETE FROM transactions WHERE id = ?').run(t.id);
  if (t.receipt_file) removeFile(path.join(UPLOAD_DIR, t.receipt_file));
  flash(req, 'success', 'Buchung gelöscht.');
  res.redirect('/finanzen');
});

module.exports = router;
