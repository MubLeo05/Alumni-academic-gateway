'use strict';
// Budgets, welche die Schule pro Event oder pro Semester zuspricht.
const express = require('express');
const { db } = require('../db');
const { forbidden } = require('../middleware');
const { canFinance } = require('../permissions');
const { budgetStats, assignEventExpenses } = require('../budgets');
const { currentSemester, semesterSuggestions } = require('../fees');
const { flash, str, parseAmount, centsToInput, today, fmtCHF, stamp, isStale, staleMessage } = require('../helpers');

const router = express.Router();

function requireFinance(req, res, next) {
  if (!canFinance(req.user)) return forbidden(res);
  next();
}

function formData() {
  return {
    events: db.prepare('SELECT id, name, date FROM events ORDER BY date DESC').all(),
    semesters: semesterSuggestions(),
  };
}

function readBudget(req) {
  const b = {
    title: str(req.body.title, 200),
    scope: req.body.scope === 'event' ? 'event' : 'semester',
    event_id: Number(req.body.event_id) || null,
    semester: str(req.body.semester, 20),
    amount: str(req.body.amount, 30),
    note: str(req.body.note, 2000),
  };
  b.amount_cents = /^0+([.,]0+)?$/.test(b.amount) ? 0 : parseAmount(b.amount);
  let error = null;
  if (b.amount_cents === null) error = 'Bitte gib einen gültigen Betrag ein (z.B. 1500, höchstens 1’000’000).';
  else if (b.scope === 'event' && !(b.event_id && db.prepare('SELECT 1 FROM events WHERE id = ?').get(b.event_id)))
    error = 'Bitte wähle das Event, für das dieses Budget gilt.';
  else if (b.scope === 'semester' && !/^(HS|FS) \d{4}$/.test(b.semester))
    error = 'Bitte gib das Semester an, z.B. «HS 2026» oder «FS 2027».';
  if (b.scope === 'event') b.semester = null;
  else b.event_id = null;
  if (!error && !b.title) {
    b.title = b.scope === 'event'
      ? `Budget ${db.prepare('SELECT name FROM events WHERE id = ?').get(b.event_id).name}`
      : `Semesterbudget ${b.semester}`;
  }
  return { b, error };
}

router.get('/neu', requireFinance, (req, res) => {
  const eventId = Number(req.query.event) || null;
  res.render('finance/budget-form', {
    title: 'Neues Budget', isNew: true, ...formData(),
    b: { scope: eventId ? 'event' : 'semester', event_id: eventId, semester: currentSemester(), received_now: 0 },
  });
});

router.post('/neu', requireFinance, (req, res) => {
  const { b, error } = readBudget(req);
  b.received_now = req.body.received_now === '1' ? 1 : 0;
  if (error) {
    res.locals.flash = [{ type: 'error', message: error }];
    return res.status(400).render('finance/budget-form', { title: 'Neues Budget', isNew: true, b, ...formData() });
  }
  const info = db
    .prepare('INSERT INTO budgets (title, scope, event_id, semester, amount_cents, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(b.title, b.scope, b.event_id, b.semester, b.amount_cents, b.note || null, req.user.id);
  // Schule hat bereits überwiesen → gleich als Einnahme verbuchen
  if (b.received_now && b.amount_cents > 0) {
    db.prepare(
      `INSERT INTO transactions (kind, amount_cents, date, description, category, event_id, budget_id, status, submitted_by, reviewed_by, reviewed_at)
       VALUES ('einnahme', ?, ?, ?, 'Budget Schule', ?, ?, 'genehmigt', ?, ?, datetime('now'))`
    ).run(b.amount_cents, today(), `Zahlung Schule: ${b.title}`, b.event_id, info.lastInsertRowid, req.user.id, req.user.id);
  }
  const assigned = assignEventExpenses(info.lastInsertRowid);
  flash(req, 'success', `Budget erfasst.${assigned ? ` ${assigned === 1 ? 'Eine schon erfasste Ausgabe' : `${assigned} schon erfasste Ausgaben`} des Events ${assigned === 1 ? 'zählt' : 'zählen'} jetzt dazu.` : ''}`);
  res.redirect(`/mitgliederbereich/finanzen/budgets/${info.lastInsertRowid}`);
});

function loadBudget(req, res) {
  const b = budgetStats('WHERE b.id = ?', [Number(req.params.id)])[0];
  if (!b) res.status(404).render('error', { title: 'Nicht gefunden', message: 'Budget nicht gefunden.' });
  return b;
}

router.get('/:id', (req, res) => {
  const b = loadBudget(req, res);
  if (!b) return;
  const transactions = db
    .prepare(
      `SELECT t.*, s.display_name AS submitter FROM transactions t LEFT JOIN person_names s ON s.id = t.submitted_by
       WHERE t.budget_id = ? ORDER BY t.date DESC, t.id DESC`
    )
    .all(b.id);
  res.render('finance/budget-show', { title: b.title, b, transactions });
});

const budgetStamp = (b) => stamp(b.title, b.scope, b.event_id, b.semester, b.amount_cents, b.note);

router.get('/:id/bearbeiten', requireFinance, (req, res) => {
  const b = loadBudget(req, res);
  if (!b) return;
  res.render('finance/budget-form', {
    title: 'Budget bearbeiten', isNew: false, seen: budgetStamp(b), b: { ...b, amount: centsToInput(b.amount_cents) }, ...formData(),
  });
});

router.post('/:id/bearbeiten', requireFinance, (req, res) => {
  const existing = loadBudget(req, res);
  if (!existing) return;
  const { b, error } = readBudget(req);
  const stale = !error && isStale(req, budgetStamp(existing)) ? staleMessage('Dieses Budget', {
    Betrag: [fmtCHF(existing.amount_cents), fmtCHF(b.amount_cents)], Bezeichnung: [existing.title, b.title], Notiz: [existing.note, b.note],
    'Gilt für': [existing.event_name || existing.semester, b.event_id ? db.prepare('SELECT name FROM events WHERE id = ?').get(b.event_id).name : b.semester],
  }) : null;
  if (error || stale) {
    res.locals.flash = [{ type: 'error', message: error || stale }];
    return res.status(error ? 400 : 409).render('finance/budget-form', {
      title: 'Budget bearbeiten', isNew: false, seen: stale ? budgetStamp(existing) : str(req.body.seen, 40) || budgetStamp(existing), b: { ...existing, ...b }, ...formData(),
    });
  }
  db.prepare('UPDATE budgets SET title = ?, scope = ?, event_id = ?, semester = ?, amount_cents = ?, note = ? WHERE id = ?')
    .run(b.title, b.scope, b.event_id, b.semester, b.amount_cents, b.note || null, existing.id);
  assignEventExpenses(existing.id);
  flash(req, 'success', 'Budget gespeichert.');
  res.redirect(`/mitgliederbereich/finanzen/budgets/${existing.id}`);
});

router.post('/:id/loeschen', requireFinance, (req, res) => {
  const b = loadBudget(req, res);
  if (!b) return;
  // Buchungen bleiben bestehen, verlieren nur die Zuordnung (ON DELETE SET NULL)
  db.prepare('UPDATE transactions SET budget_id = NULL WHERE budget_id = ?').run(b.id);
  db.prepare('DELETE FROM budgets WHERE id = ?').run(b.id);
  flash(req, 'success', `Budget «${b.title}» gelöscht. Die zugeordneten Buchungen bleiben erhalten.`);
  res.redirect('/mitgliederbereich/finanzen');
});

module.exports = router;
