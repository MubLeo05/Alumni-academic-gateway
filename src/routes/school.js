'use strict';
/*
 * Bereich der Schule (Kontotyp «schule»): nur lesen. Welche Adressen ein Schul-Login überhaupt öffnen darf,
 * regelt schoolAccessGuard in src/middleware.js.
 * Bewusst nur das Nötige aus der Datenbank holen: keine internen Beschreibungen, Notizen, Gäste oder Belege.
 */
const express = require('express');
const { db } = require('../db');
const { forbidden } = require('../middleware');
const { budgetStats } = require('../budgets');
const { eventStatement } = require('../statement');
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
    `SELECT e.id, e.name, e.date, e.location, e.closed_at, e.approved_praes_at, e.approved_quaestor_at,
            c.display_name AS closed_by_name, ap.display_name AS approved_praes_name, aq.display_name AS approved_quaestor_name
     FROM events e
     LEFT JOIN users c ON c.id = e.closed_by
     LEFT JOIN users ap ON ap.id = e.approved_praes_by
     LEFT JOIN users aq ON aq.id = e.approved_quaestor_by
     WHERE e.id = ? AND ${RELEASED}`
  ).get(Number(req.params.id));
  if (!e) return res.status(404).render('error', { title: 'Nicht gefunden', message: 'Diese Abrechnung gibt es nicht oder sie ist noch nicht freigegeben.' });
  res.render('events/statement', { title: `Abrechnung ${e.name}`, e, s: eventStatement(e), backUrl: '/schule#abrechnungen', backLabel: 'Zurück zur Übersicht' });
});

module.exports = router;
