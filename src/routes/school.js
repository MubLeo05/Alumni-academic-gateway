'use strict';
/*
 * Bereich der Schule (Kontotyp «schule»): nur lesen. Welche Adressen ein Schul-Login überhaupt öffnen darf,
 * regelt schoolAccessGuard in src/middleware.js.
 * Bewusst nur das Nötige aus der Datenbank holen: keine internen Beschreibungen, Notizen oder Gäste. Belege nur zu Positionen einer freigegebenen Abrechnung.
 */
const express = require('express');
const path = require('node:path');
const { db, UPLOAD_DIR } = require('../db');
const { forbidden } = require('../middleware');
const { budgetStats } = require('../budgets');
const { eventStatement } = require('../statement');
const { signaturesFor } = require('../signatures');
const { today } = require('../helpers');

const router = express.Router();

router.use((req, res, next) => (req.user.account_type === 'schule' ? next() : forbidden(res)));

// Eine Abrechnung sieht die Schule erst, wenn sie abgeschlossen und von Präsidium UND Quästor freigegeben ist.
const RELEASED = 'e.closed_at IS NOT NULL AND e.approved_praes_at IS NOT NULL AND e.approved_quaestor_at IS NOT NULL';

router.get('/', (req, res) => {
  res.render('school/index', {
    title: 'Übersicht',
    planned: db.prepare(
      `SELECT e.id, e.name, e.date, e.location, (SELECT SUM(b.amount_cents) FROM budgets b WHERE b.event_id = e.id) AS budget_cents
       FROM events e WHERE e.date >= ? AND e.closed_at IS NULL ORDER BY e.date, e.id`
    ).all(today()),
    budgets: budgetStats(),
    statements: db.prepare(`SELECT e.id, e.name, e.date FROM events e WHERE ${RELEASED} ORDER BY e.date DESC, e.id DESC`).all(),
  });
});

router.get('/abrechnung/:id', (req, res) => {
  const e = db.prepare(
    `SELECT e.id, e.name, e.date, e.location, e.closed_at, e.approved_praes_at, e.approved_quaestor_at, e.approved_praes_by, e.approved_quaestor_by,
            c.display_name AS closed_by_name, ap.display_name AS approved_praes_name, aq.display_name AS approved_quaestor_name
     FROM events e
     LEFT JOIN person_names c ON c.id = e.closed_by
     LEFT JOIN person_names ap ON ap.id = e.approved_praes_by
     LEFT JOIN person_names aq ON aq.id = e.approved_quaestor_by
     WHERE e.id = ? AND ${RELEASED}`
  ).get(Number(req.params.id));
  if (!e) return res.status(404).render('error', { title: 'Nicht gefunden', message: 'Diese Abrechnung gibt es nicht oder sie ist noch nicht freigegeben.' });
  const s = eventStatement(e);
  res.render('events/statement', { title: `Abrechnung ${e.name}`, e, s, signatures: signaturesFor(e, s), backUrl: '/mitgliederbereich/schule#abrechnungen', backLabel: 'Zurück zur Übersicht', receiptBase: `/mitgliederbereich/schule/abrechnung/${e.id}/quittung` });
});

// Quittung zu einer Position: nur genehmigte Ausgaben eines Events, dessen Abrechnung freigegeben ist.
router.get('/abrechnung/:id/quittung/:tid', (req, res) => {
  const missing = () => res.status(404).render('error', { title: 'Nicht gefunden', message: 'Diese Quittung gibt es nicht oder die Abrechnung ist noch nicht freigegeben.' });
  const t = db.prepare(
    `SELECT t.receipt_file, t.receipt_name FROM transactions t JOIN events e ON e.id = t.event_id
     WHERE t.id = ? AND e.id = ? AND t.kind = 'ausgabe' AND t.status = 'genehmigt' AND t.receipt_file IS NOT NULL AND ${RELEASED}`
  ).get(Number(req.params.tid), Number(req.params.id));
  if (!t) return missing();
  const inline = /\.(pdf|jpe?g|png|webp)$/i.test(t.receipt_file);
  res.sendFile(path.join(UPLOAD_DIR, t.receipt_file), {
    headers: { 'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(t.receipt_name || t.receipt_file)}` },
  }, (err) => { if (err && !res.headersSent) missing(); });
});

module.exports = router;
