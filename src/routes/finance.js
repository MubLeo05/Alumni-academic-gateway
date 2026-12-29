'use strict';
const express = require('express');
const path = require('node:path');
const { db, tx, getSetting, UPLOAD_DIR } = require('../db');
const { withUpload, forbidden } = require('../middleware');
const { financeSummary } = require('../finance-summary');
const {
  canFinance: isFinance, isAdmin, hasPosition, canApproveReceipt, canReviewReceipts, canApproveEventFees,
} = require('../permissions');

const isEventFees = (t) => /^eventfees:\d+$/.test(t.source || '');

const { directPayoutBlocker, GROUPS: REFUND_GROUPS, settleGroup, undoLast, ownOnly, allOpenRefunds, settleIds } = require('../refunds');
const { budgetStats, eventBudgetId, fitsEvent } = require('../budgets');
const { myMoney, openMoney, eventMoney } = require('../money-overview');
const { sourceInfo } = require('../fees');
const { pendingSettlements, isSettled } = require('../settlement');
const { openReceipts, countToReview } = require('../receipts');
const {
  flash, str, parseAmount, isIsoDate, today, removeFile, toCsv, centsToInput, fmtDate, fmtCHF, STATUS_LABELS, PAID_BY,
  paidByLabel, settledLabel, stamp, isStale, staleMessage,
} = require('../helpers');

const router = express.Router();

/** Die Schule zahlt eine private Auslage zurück: die Person, die das Geld ausgelegt hat, darf den Erhalt selbst bestätigen. */
const ownSchoolRefund = (user, t) => t.kind === 'ausgabe' && t.paid_by === 'privat' && t.refund_by === 'schule' && t.submitted_by === user.id;

function categories() {
  return getSetting('categories', 'Event, Material, Verpflegung, Raummiete, Werbung, Mitgliederbeiträge, Teilnahmebeiträge, Budget Schule, Sponsoring, Spesen, Diverses')
    .split(',').map((c) => c.trim()).filter(Boolean);
}

function formData() {
  return {
    categories: categories(),
    events: db.prepare('SELECT id, name, date FROM events ORDER BY date DESC').all(),
    budgets: db
      .prepare(
        `SELECT b.id, b.title, b.scope, b.semester, e.name AS event_name
         FROM budgets b LEFT JOIN events e ON e.id = b.event_id ORDER BY b.created_at DESC`
      )
      .all(),
    users: db.prepare("SELECT p.id, p.display_name FROM users u JOIN person_names p ON p.id = u.id WHERE u.active = 1 AND u.account_type != 'schule' ORDER BY p.display_name").all(),
  };
}

/** Eine Buchung mit allen Namen, die für Regeln und Anzeige nötig sind (oder undefined). */
function getTx(id) {
  return db
    .prepare(
      `SELECT t.*, s.display_name AS submitter, rn.display_name AS reviewer, r.role AS reviewer_role, r.position AS reviewer_position,
              e.name AS event_name, e.closed_at AS event_closed_at, b.title AS budget_title
       FROM transactions t
       LEFT JOIN person_names s ON s.id = t.submitted_by
       LEFT JOIN users r ON r.id = t.reviewed_by
       LEFT JOIN person_names rn ON rn.id = t.reviewed_by
       LEFT JOIN events e ON e.id = t.event_id
       LEFT JOIN budgets b ON b.id = t.budget_id
       WHERE t.id = ?`
    )
    .get(id);
}

function loadTx(req, res) {
  const t = getTx(Number(req.params.id));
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

const LIST_SQL = `SELECT t.*, s.display_name AS submitter, e.name AS event_name, b.title AS budget_title
  FROM transactions t LEFT JOIN person_names s ON s.id = t.submitted_by LEFT JOIN events e ON e.id = t.event_id
  LEFT JOIN budgets b ON b.id = t.budget_id`;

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
    title: 'Finanzen', summary: financeSummary(), transactions, years, filters, byCategory, budgets: budgetStats(),
    mine: myMoney(req.user.id), ev: eventMoney(Number(req.query.event) || null), openMoney: openMoney(),
    settlementsPending: pendingSettlements(),
    toReview: countToReview(req.user),
  });
});

const settledError = (t) => `Diese Auslage steckt in der Abrechnung von «${t.event_name}», und das Event ist abgeschlossen. Die Präsidentin oder der Admin muss es zuerst wieder öffnen.`;

// Was man beim Prüfen vor sich hat. Ändert sich davon etwas, muss man die Quittung zuerst nochmals anschauen.
const receiptStamp = (t) => stamp(t.kind, t.amount_cents, t.date, t.description, t.event_id, t.paid_by, t.submitted_by, t.receipt_file, t.status);
const formStamp = (t) => stamp(receiptStamp(t), t.category, t.budget_id, t.refund_by, t.reimbursed_at);

/**
 * Prüft eine Quittung (genehmigen, ablehnen, zurücksetzen). Einzige Stelle mit den Regeln –
 * Einzel- und Sammel-Prüfung benutzen beide diese Funktion. Liefert { error } oder { refundBy }.
 */
function reviewReceipt(user, t, { status, comment, refundBy: wanted }) {
  if (t.source) return { error: 'Diese Buchung wird automatisch berechnet.' };
  if (!canApproveReceipt(user, t)) return { error: 'Diese Quittung hast du selbst eingereicht, erfasst oder geändert. Prüfen muss sie jemand anderes aus Präsidium oder Quästor.' };
  if (!STATUS_LABELS[status]) return { error: 'Ungültige Aktion.' };
  // Zwei Personen prüfen gleichzeitig: Die zweite darf nicht nachträglich ändern, wer zurückzahlt
  if (status === t.status) return { error: `Diese Quittung ist inzwischen schon «${STATUS_LABELS[status]}»${t.reviewer ? ` (${t.reviewer})` : ''}. Es wurde nichts geändert.` };
  if (status !== 'genehmigt' && isSettled(t)) return { error: settledError(t) };
  if (status !== 'genehmigt' && t.reimbursed_at) return { error: `Diese Ausgabe ist schon als «${settledLabel(t)}» markiert. Setze zuerst das zurück.` };
  if (status === 'abgelehnt' && !comment) return { error: 'Bitte gib beim Ablehnen einen Grund an.' };
  // Private Auslage: Wer genehmigt, legt fest, wer das Geld zurückzahlt – der Verein oder die Schule.
  let refundBy = t.refund_by;
  if (t.kind === 'ausgabe' && t.paid_by === 'privat') {
    if (status === 'genehmigt') {
      refundBy = ['verein', 'schule'].includes(wanted) ? wanted : null;
      if (!refundBy) return { error: 'Bitte wähle beim Genehmigen, wer das Geld zurückzahlt: der Verein oder die Schule.' };
      // Der Verein zahlt über die Event-Abrechnung zurück – die ist bei einem abgeschlossenen Event schon gemacht
      if (refundBy === 'verein' && t.event_closed_at) {
        return { error: `Das Event «${t.event_name}» ist bereits abgeschlossen. Damit der Verein zurückzahlen kann, muss die Präsidentin oder der Admin es zuerst wieder öffnen, oder du wählst «die Schule».` };
      }
    } else if (status === 'offen' && !t.reimbursed_at) {
      refundBy = null; // bei der nächsten Genehmigung neu festlegen
    }
  }
  const open = status === 'offen';
  db.prepare(
    `UPDATE transactions SET status = ?, review_comment = ?, refund_by = ?, reviewed_by = ?,
       reviewed_at = ${open ? 'NULL' : "datetime('now')"} WHERE id = ?`
  ).run(status, comment || null, refundBy, open ? null : user.id, t.id);
  return { refundBy };
}

// ---------- Mehrere Quittungen auf einmal prüfen ----------
router.get('/pruefen', (req, res) => {
  if (!canReviewReceipts(req.user)) return forbidden(res);
  const open = openReceipts();
  const receipts = open.filter((t) => canApproveReceipt(req.user, t));
  // Nach Event gruppieren; Quittungen ohne Event am Schluss
  const groups = [];
  for (const t of receipts) {
    let g = groups.find((x) => x.id === t.event_id);
    if (!g) groups.push((g = { id: t.event_id, name: t.event_name || 'Ohne Event', closed: !!t.event_closed_at, items: [] }));
    g.items.push(t);
  }
  groups.sort((a, b) => (a.id === null) - (b.id === null));
  res.render('finance/review', {
    title: 'Quittungen prüfen', groups, count: receipts.length,
    hasPrivate: receipts.some((t) => t.paid_by === 'privat'),
    receiptStamp, blockedOwn: open.filter((t) => !canApproveReceipt(req.user, t)),
  });
});

router.post('/pruefen', (req, res) => {
  if (!canReviewReceipts(req.user)) return forbidden(res);
  const ids = [...new Set([].concat(req.body.ids || []).map(Number).filter(Number.isInteger))].slice(0, 300);
  if (!ids.length) {
    flash(req, 'error', 'Bitte wähle mindestens eine Quittung aus.');
    return res.redirect('/mitgliederbereich/finanzen/pruefen');
  }
  let done = 0;
  let sum = 0;
  const problems = [];
  tx(() => {
    for (const id of ids) {
      const t = getTx(id);
      if (!t || t.kind !== 'ausgabe') { problems.push('Eine Quittung gibt es nicht mehr.'); continue; }
      if (t.status !== 'offen') { problems.push(`«${t.description}»: wurde inzwischen schon geprüft.`); continue; }
      const seen = req.body[`seen_${id}`];
      if (typeof seen === 'string' && seen !== receiptStamp(t)) { problems.push(`«${t.description}»: wurde geändert, während du die Liste offen hattest. Bitte schau sie nochmals an.`); continue; }
      const own = req.body[`refund_${id}`];
      const refundBy = ['verein', 'schule'].includes(own) ? own : req.body.refund_all;
      const r = reviewReceipt(req.user, t, { status: 'genehmigt', comment: '', refundBy });
      if (r.error) problems.push(`«${t.description}» (${t.submitter || '-'}): ${r.error}`);
      else { done++; sum += t.amount_cents; }
    }
  });
  if (done) flash(req, 'success', `${done} ${done === 1 ? 'Quittung' : 'Quittungen'} genehmigt (${fmtCHF(sum)}).`);
  // Gleiche Hinweise nicht zehnmal zeigen
  problems.slice(0, 5).forEach((p) => flash(req, 'error', p));
  if (problems.length > 5) flash(req, 'error', `… und ${problems.length - 5} weitere nicht genehmigt.`);
  res.redirect('/mitgliederbereich/finanzen/pruefen');
});

router.get('/export.csv', (req, res) => {
  const { sql, params } = listFilters(req.query);
  const rows = db.prepare(`${LIST_SQL} ${sql} ORDER BY t.date, t.id`).all(...params);
  const csv = toCsv(
    ['Datum', 'Art', 'Betrag CHF', 'Beschreibung', 'Kategorie', 'Event', 'Budget', 'Status', 'Eingereicht von', 'Bezahlt durch', 'Erledigt am'],
    rows.map((t) => [
      fmtDate(t.date), t.kind === 'einnahme' ? 'Einnahme' : 'Ausgabe', centsToInput(t.amount_cents), t.description,
      t.category || '', t.event_name || '', t.budget_title || '', STATUS_LABELS[t.status], t.submitter || '',
      paidByLabel(t), t.reimbursed_at ? t.reimbursed_at.slice(0, 10) : '',
    ])
  );
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="finanzen-${today()}.csv"`);
  res.send(csv);
});

// ---------- Neue Quittung / Buchung ----------
// ---------- Offene Rückerstattungen über alle Events ----------
// Alle sehen zuerst ihre eigenen; Quästor/Admin können auf «alle» umschalten.
router.get('/rueckerstattungen', (req, res) => {
  const fin = isFinance(req.user);
  const all = fin && req.query.ansicht === 'alle';
  res.render('finance/refunds', { title: 'Offene Rückerstattungen', open: allOpenRefunds(all ? null : req.user.id, fin), fin, all });
});

router.post('/rueckerstattungen', (req, res) => {
  const ids = [].concat(req.body.ids || []).map(Number).filter(Number.isInteger);
  const r = settleIds(ids, req.user.id, isFinance(req.user));
  flash(req, r.count ? 'success' : 'error', r.count
    ? `${r.count} ${r.count === 1 ? 'Beleg' : 'Belege'} (${fmtCHF(r.total)}) als erledigt markiert.`
    : 'Es wurde nichts markiert: nichts ausgewählt, schon erledigt oder nicht deine Rückerstattung.');
  if (req.body.back === 'start') return res.redirect('/mitgliederbereich');
  if (req.body.back === 'finanzen') return res.redirect('/mitgliederbereich/finanzen');
  res.redirect(`/mitgliederbereich/finanzen/rueckerstattungen${req.body.ansicht === 'alle' ? '?ansicht=alle' : ''}`);
});

router.get('/neu', (req, res) => {
  const fin = isFinance(req.user);
  const budgetId = Number(req.query.budget) || null;
  const budget = budgetId ? db.prepare('SELECT id, title, event_id FROM budgets WHERE id = ?').get(budgetId) : null;
  res.render('finance/form', {
    title: fin ? 'Neue Buchung' : 'Quittung einreichen',
    t: {
      kind: fin && req.query.art === 'einnahme' ? 'einnahme' : 'ausgabe',
      date: today(),
      event_id: Number(req.query.event) || (budget && budget.event_id) || null,
      budget_id: budget ? budget.id : null,
      category: fin && req.query.art === 'einnahme' && budget ? 'Budget Schule' : '',
      description: fin && req.query.art === 'einnahme' && budget ? `Zahlung Schule: ${budget.title}` : '',
      paid_by: fin ? 'verein' : 'privat',
      status: 'genehmigt',
      submitted_by: req.user.id,
    },
    isNew: true, seen: '',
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
    budget_id: Number(req.body.budget_id) || null,
    // Wer hat bezahlt? privat (Rückerstattung), verein (Vereinskonto), schule (Rechnung direkt an die Schule)
    paid_by: PAID_BY[req.body.paid_by] ? req.body.paid_by : existing && existing.paid_by ? existing.paid_by : 'privat',
    // Wer eine private Auslage zurückzahlt (Verein oder Schule), legt erst die genehmigende Person fest
    // (siehe /pruefen). Beim Einreichen und Bearbeiten bleibt der bisherige Wert unverändert.
    refund_by: existing ? existing.refund_by : null,
    // Nur Quästor/Admin dürfen Status und «eingereicht von» setzen
    status: fin && STATUS_LABELS[req.body.status] ? req.body.status : existing ? existing.status : 'offen',
    edited_by: existing ? existing.edited_by : null,
    submitted_by: fin && Number(req.body.submitted_by) ? Number(req.body.submitted_by) : existing ? existing.submitted_by : req.user.id,
  };
  if (existing && !fin) t.kind = existing.kind;
  // Ausgaben (Quittungen) genehmigt man nie über dieses Formular, sondern nur über «Prüfung»
  if (t.kind === 'ausgabe') {
    t.status = existing && existing.kind === 'ausgabe' ? existing.status : 'offen';
    // Wer etwas Wichtiges ändert, darf die Quittung danach nicht selbst genehmigen (siehe canApproveReceipt).
    // War sie schon genehmigt, gilt die Genehmigung nicht mehr.
    const changed = existing && (existing.kind !== t.kind || existing.amount_cents !== t.amount_cents || existing.paid_by !== t.paid_by
      || existing.submitted_by !== t.submitted_by || !!req.file);
    if (changed) t.edited_by = req.user.id;
    if (changed && t.status === 'genehmigt') t.reopened = true;
  }
  // Vereinsmitglieder reichen nur private Auslagen ein (Rückerstattung legt der Quästor bei der Prüfung fest)
  if (req.user.account_type === 'mitglied') {
    t.paid_by = 'privat';
    t.budget_id = null;
  }
  if (t.kind === 'einnahme') t.paid_by = null;
  if (t.paid_by !== 'privat') t.refund_by = null;
  t.reimburse = t.paid_by === 'privat' ? 1 : 0;
  let error = req.uploadError || null;
  const clubRefund = t.refund_by === 'verein'; // vor dem Zurücksetzen merken
  if (t.reopened) {
    if (existing.reimbursed_at) error ||= 'Diese Quittung ist schon bezahlt. Betrag, Beleg und Person können nicht mehr geändert werden.';
    else { t.status = 'offen'; t.refund_by = null; }
  }
  if (!error && t.kind === 'ausgabe' && t.paid_by === 'privat' && t.status === 'genehmigt' && !t.refund_by) {
    error = 'Bitte wähle beim Genehmigen, wer das Geld zurückzahlt: der Verein oder die Schule.';
  }
  if (!error && existing && isSettled(existing)
    && ['kind', 'amount_cents', 'event_id', 'paid_by', 'submitted_by'].some((k) => existing[k] !== t[k])) error = settledError(existing);
  // Abgeschlossenes Event: keine neuen privaten Auslagen, die der Verein zurückzahlt – sonst stimmt die Abrechnung nicht
  if (!error && t.event_id && t.paid_by === 'privat' && clubRefund && t.status !== 'abgelehnt') {
    const ev = db.prepare('SELECT name, closed_at FROM events WHERE id = ?').get(t.event_id);
    const unchanged = existing && !t.reopened && existing.event_id === t.event_id && existing.paid_by === 'privat'
      && (existing.refund_by || 'verein') === 'verein' && existing.amount_cents === t.amount_cents;
    if (ev && ev.closed_at && !unchanged) {
      error = `Das Event «${ev.name}» ist bereits abgeschlossen und abgerechnet. Die Präsidentin oder der Admin muss es zuerst wieder öffnen.`;
    }
  }
  if (!error && !t.amount_cents) error = 'Bitte gib einen gültigen Betrag ein (z.B. 42.50, höchstens 1’000’000).';
  if (!error && !isIsoDate(t.date)) error = 'Bitte gib ein gültiges Datum ein.';
  if (!error && !t.description) error = 'Bitte beschreibe, wofür das Geld war.';
  if (!error && t.category && !categories().includes(t.category) && !(existing && existing.category === t.category)) t.category = '';
  if (!error && t.event_id && !db.prepare('SELECT 1 FROM events WHERE id = ?').get(t.event_id)) t.event_id = null;
  if (!error && t.budget_id && !db.prepare('SELECT 1 FROM budgets WHERE id = ?').get(t.budget_id)) t.budget_id = null;
  if (!error && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(t.submitted_by)) t.submitted_by = req.user.id;
  if (!error && t.status === 'abgelehnt' && !fin) t.status = 'offen';
  // Genehmigen/Ablehnen nur durch Quästor, Präsidentin, Vize – und nie die eigene Quittung
  t.created_by = existing ? existing.created_by : req.user.id;
  const prevStatus = existing ? existing.status : 'offen';
  if (!error && t.status !== prevStatus && t.status !== 'offen' && !canApproveReceipt(req.user, t)) {
    if (!existing) {
      t.status = 'offen';
      t.needsOtherReviewer = true;
    } else {
      error = 'Du darfst diese Quittung nicht selbst genehmigen oder ablehnen. Das muss jemand anderes aus Präsidium oder Quästor machen.';
    }
  }
  // Das Budget eines anderen Events passt nicht, z.B. wenn die Ausgabe gerade einem anderen Event zugeordnet wird
  if (!error && t.kind === 'ausgabe' && !fitsEvent(t.budget_id, t.event_id)) t.budget_id = null;
  // Ausgabe zu einem Event ohne Budget-Angabe: automatisch dem Event-Budget zuordnen
  if (!error && !t.budget_id && t.kind === 'ausgabe' && t.event_id) {
    t.budget_id = eventBudgetId(t.event_id);
  }
  // Vorstandsmitglieder müssen für Ausgaben immer einen Beleg hochladen.
  if (!error && !fin && !req.file && !(existing && existing.receipt_file)) error = 'Bitte lade die Quittung (Foto oder PDF) hoch.';
  return { t, error };
}

function renderForm(res, req, t, isNew, status = 200, seen = '') {
  res.status(status).render('finance/form', {
    title: isNew ? (isFinance(req.user) ? 'Neue Buchung' : 'Quittung einreichen') : 'Buchung bearbeiten',
    t, isNew, seen, ...formData(),
  });
}

router.post('/neu', withUpload('receipt'), (req, res) => {
  const { t, error } = readForm(req, null);
  if (error) {
    if (req.file) removeFile(req.file.path);
    res.locals.flash = [{ type: 'error', message: error }];
    return renderForm(res, req, t, true, 400);
  }
  const reviewed = t.status !== 'offen';
  const info = db
    .prepare(
      `INSERT INTO transactions (kind, amount_cents, date, description, category, event_id, budget_id, receipt_file, receipt_name,
                                 status, reimburse, paid_by, refund_by, submitted_by, created_by, reviewed_by, reviewed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${reviewed ? "datetime('now')" : 'NULL'})`
    )
    .run(
      t.kind, t.amount_cents, t.date, t.description, t.category || null, t.event_id, t.budget_id,
      req.file ? req.file.filename : null, req.file ? req.file.originalname.slice(0, 200) : null,
      t.status, t.reimburse, t.paid_by, t.refund_by, t.submitted_by, req.user.id, reviewed ? req.user.id : null
    );
  flash(req, 'success',
    t.status !== 'offen' ? 'Buchung erfasst.'
      : canApproveReceipt(req.user, t) ? 'Quittung erfasst. Du kannst sie jetzt prüfen und genehmigen.'
      : canReviewReceipts(req.user) ? 'Quittung eingereicht. Genehmigen muss sie jemand anderes aus Präsidium oder Quästor.'
        : 'Quittung eingereicht. Sie wird vom Quästor oder vom Präsidium geprüft.');
  res.redirect(`/mitgliederbereich/finanzen/${info.lastInsertRowid}`);
});

// ---------- Detail / Bearbeiten ----------
function canEdit(user, t) {
  if (t.source) return false; // automatische Sammelbuchung, wird aus den Zahlungen berechnet
  if (isAdmin(user)) return true;
  // Eine eigene, bereits geprüfte Quittung darf man nicht nachträglich ändern (sonst wäre die Prüfung wertlos)
  const own = t.submitted_by === user.id;
  if (own && t.kind === 'ausgabe' && t.status !== 'offen') return false;
  return isFinance(user) || (t.submitted_by === user.id && t.status === 'offen');
}
function canDelete(user, t) {
  if (t.source) return false;
  return isAdmin(user) || (t.submitted_by === user.id && t.status === 'offen');
}

router.get('/:id', (req, res) => {
  const t = loadTx(req, res);
  if (!t) return;
  res.render('finance/show', {
    seen: receiptStamp(t),
    title: t.description, t, source: sourceInfo(t.source),
    canEdit: canEdit(req.user, t), canDelete: canDelete(req.user, t) && !isSettled(t), settled: isSettled(t),
    canReview: !t.source && canApproveReceipt(req.user, t),
    canApproveFees: isEventFees(t) && canApproveEventFees(req.user),
    payoutBlocker: directPayoutBlocker(t),
    mayMarkRefund: isFinance(req.user) || ownSchoolRefund(req.user, t),
    fromList: req.query.von === 'liste',
    isOwnReceipt: canReviewReceipts(req.user) && !canApproveReceipt(req.user, t),
  });
});

router.get('/:id/bearbeiten', (req, res) => {
  const t = loadTx(req, res);
  if (!t) return;
  if (!canEdit(req.user, t)) return forbidden(res);
  renderForm(res, req, { ...t, amount: centsToInput(t.amount_cents) }, false, 200, formStamp(t));
});

router.post('/:id/bearbeiten', withUpload('receipt'), (req, res) => {
  const existing = loadTx(req, res);
  if (!existing) { if (req.file) removeFile(req.file.path); return; }
  if (!canEdit(req.user, existing)) { if (req.file) removeFile(req.file.path); return forbidden(res); }
  const { t, error } = readForm(req, existing);
  const eventName = (id) => (id ? (db.prepare('SELECT name FROM events WHERE id = ?').get(id) || {}).name : '');
  const person = (id) => (db.prepare('SELECT display_name FROM person_names WHERE id = ?').get(id) || {}).display_name;
  const stale = !error && isStale(req, formStamp(existing)) ? staleMessage('Diese Buchung', {
    Betrag: [fmtCHF(existing.amount_cents), fmtCHF(t.amount_cents)], Datum: [fmtDate(existing.date), fmtDate(t.date)],
    Beschreibung: [existing.description, t.description], Kategorie: [existing.category, t.category],
    Event: [existing.event_name, eventName(t.event_id)], Person: [existing.submitter, person(t.submitted_by)],
    Zahlungsart: [PAID_BY[existing.paid_by], PAID_BY[t.paid_by]], Status: [STATUS_LABELS[existing.status], STATUS_LABELS[t.status]],
  }) : null;
  if (error || stale) {
    if (req.file) removeFile(req.file.path);
    res.locals.flash = [{ type: 'error', message: error || `${stale}${req.file ? ' Wähle dafür den Beleg nochmals aus.' : ''}` }];
    return renderForm(res, req, { ...existing, ...t, status: existing.status }, false, error ? 400 : 409, stale ? formStamp(existing) : str(req.body.seen, 40) || formStamp(existing));
  }
  const statusChanged = t.status !== existing.status;
  db.prepare(
    `UPDATE transactions SET kind = ?, amount_cents = ?, date = ?, description = ?, category = ?, event_id = ?, budget_id = ?,
       reimburse = ?, paid_by = ?, refund_by = ?, receipt_file = ?, receipt_name = ?, status = ?, submitted_by = ?, edited_by = ?
       ${statusChanged ? `, reviewed_by = ?, reviewed_at = ${t.status === 'offen' ? 'NULL' : "datetime('now')"}` : ''}
       ${t.paid_by !== existing.paid_by || t.refund_by !== existing.refund_by ? ', reimbursed_at = NULL' : ''}
     WHERE id = ?`
  ).run(
    t.kind, t.amount_cents, t.date, t.description, t.category || null, t.event_id, t.budget_id,
    t.reimburse, t.paid_by, t.refund_by,
    req.file ? req.file.filename : existing.receipt_file,
    req.file ? req.file.originalname.slice(0, 200) : existing.receipt_name,
    t.status, t.submitted_by, t.edited_by,
    ...(statusChanged ? [t.status === 'offen' ? null : req.user.id] : []),
    existing.id
  );
  if (req.file && existing.receipt_file) removeFile(path.join(UPLOAD_DIR, existing.receipt_file));
  flash(req, 'success', t.reopened ? 'Gespeichert. Weil sich etwas Wichtiges geändert hat, muss jemand anderes die Quittung nochmals genehmigen.' : 'Buchung gespeichert.');
  res.redirect(`/mitgliederbereich/finanzen/${existing.id}`);
});

// ---------- Prüfen (Quästor/Admin) ----------
router.post('/:id/pruefen', (req, res) => {
  const t = loadTx(req, res);
  if (!t) return;
  const back = req.body.back === 'start' ? '/mitgliederbereich'
    : req.body.back === 'event' && t.event_id ? `/mitgliederbereich/events/${t.event_id}#beitraege` : `/mitgliederbereich/finanzen/${t.id}`;
  if (isEventFees(t)) {
    // Teilnahmebeiträge: nur Präsidentin/Vize (oder Admin) schreiben sie dem Konto gut
    if (!canApproveEventFees(req.user)) return forbidden(res);
    const st = { genehmigen: 'genehmigt', zuruecksetzen: 'offen' }[req.body.action];
    if (!st) return res.redirect(back);
    db.prepare(
      `UPDATE transactions SET status = ?, reviewed_by = ?, reviewed_at = ${st === 'offen' ? 'NULL' : "datetime('now')"} WHERE id = ?`
    ).run(st, st === 'offen' ? null : req.user.id, t.id);
    flash(req, 'success', st === 'genehmigt'
      ? `Teilnahmebeiträge (${fmtCHF(t.amount_cents)}) genehmigt und dem Konto gutgeschrieben.`
      : 'Gutschrift der Teilnahmebeiträge zurückgenommen.');
    return res.redirect(back);
  }
  if (t.source) return forbidden(res);
  if (!canReviewReceipts(req.user) && !canApproveReceipt(req.user, t)) return forbidden(res);
  const target = req.body.back === 'liste' ? '/mitgliederbereich/finanzen/pruefen' : `/mitgliederbereich/finanzen/${t.id}`;
  const status = { genehmigen: 'genehmigt', ablehnen: 'abgelehnt', zuruecksetzen: 'offen' }[req.body.action];
  const result = status !== t.status && isStale(req, receiptStamp(t))
    ? { error: 'Diese Buchung hat sich geändert, während du sie offen hattest. Es wurde nichts gespeichert. Bitte schau sie nochmals an.' }
    : reviewReceipt(req.user, t, { status, comment: str(req.body.comment, 1000), refundBy: req.body.refund_by });
  if (result.error) {
    flash(req, 'error', result.error);
    return res.redirect(req.body.back === 'liste' ? `/mitgliederbereich/finanzen/${t.id}?von=liste` : `/mitgliederbereich/finanzen/${t.id}`);
  }
  flash(req, 'success', status === 'genehmigt' && result.refundBy
    ? `Genehmigt. Zurückzahlen wird ${result.refundBy === 'schule' ? 'die Schule' : 'der Verein'}.`
    : `Buchung ist jetzt «${STATUS_LABELS[status]}».`);
  res.redirect(target);
});

// Alle Rückerstattungen eines Events auf einmal (die Schule überweist meist alles zusammen)
router.post('/event/:eid/erstattet', (req, res) => {
  const eid = Number(req.params.eid);
  const group = Object.hasOwn(REFUND_GROUPS, String(req.body.group)) ? String(req.body.group) : null;
  // Finanzen: alles. Sonst nur die eigene Rückerstattung durch die Schule als erhalten bestätigen.
  const onlyOf = isFinance(req.user) ? null : group && ownOnly(group) ? req.user.id : undefined;
  if (onlyOf === undefined) return forbidden(res);
  const e = db.prepare('SELECT id FROM events WHERE id = ?').get(eid);
  if (!e || !group) return res.status(404).render('error', { title: 'Nicht gefunden', message: 'Event nicht gefunden.' });
  const label = REFUND_GROUPS[group].done;
  if (req.body.undo) {
    const r = undoLast(eid, group, String(req.body.undo), onlyOf);
    flash(req, r ? 'success' : 'error', r ? `Zurückgenommen: ${r.count} Belege (${fmtCHF(r.total)}) sind wieder offen.` : 'Diese Bestätigung gibt es nicht mehr.');
  } else {
    const ids = [].concat(req.body.ids || []).map(Number).filter(Number.isInteger);
    const r = settleGroup(eid, group, ids, onlyOf);
    flash(req, r.count ? 'success' : 'error', r.count
      ? `${r.count} ${r.count === 1 ? 'Beleg' : 'Belege'} (${fmtCHF(r.total)}) als «${label}» markiert.` : 'Es wurde nichts ausgewählt oder alles ist schon erledigt.');
  }
  res.redirect(`/mitgliederbereich/events/${eid}#rueckerstattungen`);
});

router.post('/:id/erstattet', (req, res) => {
  const t = loadTx(req, res);
  if (!t) return;
  if (!(isFinance(req.user) || ownSchoolRefund(req.user, t))) return forbidden(res);
  const undo = req.body.undo === '1';
  if (!undo) {
    const blocker = directPayoutBlocker(t);
    if (blocker) {
      flash(req, 'error', blocker);
      return res.redirect(`/mitgliederbereich/finanzen/${t.id}`);
    }
  } else if (t.paid_by === 'privat' && t.refund_by !== 'schule' && t.event_closed_at) {
    flash(req, 'error', 'Das Event ist abgeschlossen, Überweisungen werden in der Event-Abrechnung zurückgesetzt.');
    return res.redirect(`/mitgliederbereich/finanzen/${t.id}`);
  }
  db.prepare(`UPDATE transactions SET reimbursed_at = ${undo ? 'NULL' : "datetime('now')"} WHERE id = ?`).run(t.id);
  const what = settledLabel(t);
  flash(req, 'success', undo ? `«${what}» zurückgesetzt.` : `Als ${what} markiert.`);
  res.redirect(`/mitgliederbereich/finanzen/${t.id}`);
});

router.post('/:id/loeschen', (req, res) => {
  const t = loadTx(req, res);
  if (!t) return;
  if (!canDelete(req.user, t)) return forbidden(res);
  if (isSettled(t)) {
    flash(req, 'error', settledError(t));
    return res.redirect(`/mitgliederbereich/finanzen/${t.id}`);
  }
  db.prepare('DELETE FROM transactions WHERE id = ?').run(t.id);
  if (t.receipt_file) removeFile(path.join(UPLOAD_DIR, t.receipt_file));
  flash(req, 'success', 'Buchung gelöscht.');
  res.redirect(req.user.account_type === 'mitglied' ? '/mitgliederbereich' : '/mitgliederbereich/finanzen');
});

module.exports = router;
