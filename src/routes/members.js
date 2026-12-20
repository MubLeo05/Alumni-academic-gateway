'use strict';
// Vereinsmitglieder und Mitgliederbeiträge (pro Beitragsperiode, z.B. «2026/27» oder «HS 2026»).
const express = require('express');
const { db, tx } = require('../db');
const { forbidden } = require('../middleware');
const { canManageMembers } = require('../permissions');
const { syncMemberFees } = require('../fees');
const { flash, str, parseAmount, centsToInput, toCsv, fmtDateTime, fmtCHF } = require('../helpers');

const router = express.Router();

function requireManage(req, res, next) {
  if (!canManageMembers(req.user)) return forbidden(res);
  next();
}

const periodsList = () => db.prepare('SELECT * FROM fee_periods ORDER BY created_at DESC, id DESC').all();

function selectedPeriod(req, periods) {
  const id = Number(req.query.periode);
  return periods.find((p) => p.id === id) || periods[0] || null;
}

function memberRows(period, includeInactive) {
  return db
    .prepare(
      `SELECT m.*, mp.amount_cents AS paid_cents, mp.paid_at, u.display_name AS recorder
       FROM members m
       LEFT JOIN member_payments mp ON mp.member_id = m.id AND mp.period_id = ?
       LEFT JOIN users u ON u.id = mp.recorded_by
       ${includeInactive ? '' : 'WHERE m.active = 1'}
       ORDER BY m.active DESC, m.name COLLATE NOCASE`
    )
    .all(period ? period.id : 0);
}

router.get('/', (req, res) => {
  const periods = periodsList();
  const period = selectedPeriod(req, periods);
  const showInactive = req.query.alle === '1';
  const members = memberRows(period, showInactive);
  const active = members.filter((m) => m.active);
  const paid = active.filter((m) => m.paid_at);
  res.render('members/index', {
    title: 'Mitglieder', periods, period, members, showInactive,
    stats: {
      total: active.length,
      paid: paid.length,
      paidSum: paid.reduce((s, m) => s + m.paid_cents, 0),
      openSum: period ? (active.length - paid.length) * period.amount_cents : 0,
    },
  });
});

router.get('/export.csv', (req, res) => {
  const period = selectedPeriod(req, periodsList());
  const rows = memberRows(period, true);
  const csv = toCsv(
    ['Name', 'E-Mail', 'Aktiv', `Beitrag ${period ? period.label : ''} bezahlt`, 'Betrag CHF', 'Bezahlt am', 'Notiz'],
    rows.map((m) => [m.name, m.email || '', m.active ? 'ja' : 'nein', m.paid_at ? 'ja' : 'nein',
      m.paid_at ? centsToInput(m.paid_cents) : '', fmtDateTime(m.paid_at), m.note || ''])
  );
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="mitglieder${period ? '-' + period.label.replace(/[^\w]+/g, '-') : ''}.csv"`);
  res.send(csv);
});

/** Eine Person pro Zeile: "Name" oder "Name; E-Mail" */
function parseLines(text) {
  return String(text || '')
    .split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 2000)
    .map((line) => {
      const parts = line.split(/[;\t]|,(?=[^,]*@)/).map((p) => p.trim());
      const email = parts.find((p) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p)) || null;
      return { name: parts.filter((p) => p && p !== email).join(' ').slice(0, 200), email };
    })
    .filter((m) => m.name);
}

router.post('/neu', requireManage, (req, res) => {
  const list = parseLines(req.body.members);
  if (!list.length) {
    flash(req, 'error', 'Bitte gib mindestens einen Namen ein.');
    return res.redirect('/mitglieder');
  }
  const insert = db.prepare('INSERT INTO members (name, email) VALUES (?, ?)');
  tx(() => list.forEach((m) => insert.run(m.name, m.email)));
  flash(req, 'success', list.length === 1 ? `${list[0].name} hinzugefügt.` : `${list.length} Mitglieder hinzugefügt.`);
  res.redirect(`/mitglieder${req.body.periode ? '?periode=' + Number(req.body.periode) : ''}`);
});

// ---------- Beitragsperioden ----------
router.post('/perioden', requireManage, (req, res) => {
  const label = str(req.body.label, 40);
  const amount = parseAmount(str(req.body.amount, 30));
  if (!label || !amount) {
    flash(req, 'error', 'Bitte gib eine Bezeichnung (z.B. «2026/27») und einen Betrag an.');
    return res.redirect('/mitglieder');
  }
  if (db.prepare('SELECT 1 FROM fee_periods WHERE label = ?').get(label)) {
    flash(req, 'error', `Die Periode «${label}» gibt es schon.`);
    return res.redirect('/mitglieder');
  }
  const info = db.prepare('INSERT INTO fee_periods (label, amount_cents) VALUES (?, ?)').run(label, amount);
  flash(req, 'success', `Beitragsperiode «${label}» erstellt.`);
  res.redirect(`/mitglieder?periode=${info.lastInsertRowid}`);
});

router.post('/perioden/:pid', requireManage, (req, res) => {
  const p = db.prepare('SELECT * FROM fee_periods WHERE id = ?').get(Number(req.params.pid));
  if (!p) return res.redirect('/mitglieder');
  const label = str(req.body.label, 40);
  const amount = parseAmount(str(req.body.amount, 30));
  if (!label || !amount) {
    flash(req, 'error', 'Bitte gib eine Bezeichnung und einen Betrag an.');
    return res.redirect(`/mitglieder?periode=${p.id}`);
  }
  if (db.prepare('SELECT 1 FROM fee_periods WHERE label = ? AND id != ?').get(label, p.id)) {
    flash(req, 'error', `Die Periode «${label}» gibt es schon.`);
    return res.redirect(`/mitglieder?periode=${p.id}`);
  }
  db.prepare('UPDATE fee_periods SET label = ?, amount_cents = ? WHERE id = ?').run(label, amount, p.id);
  syncMemberFees(p.id);
  flash(req, 'success', 'Beitragsperiode gespeichert. Bereits erfasste Zahlungen behalten ihren Betrag.');
  res.redirect(`/mitglieder?periode=${p.id}`);
});

router.post('/perioden/:pid/loeschen', requireManage, (req, res) => {
  const p = db.prepare('SELECT * FROM fee_periods WHERE id = ?').get(Number(req.params.pid));
  if (!p) return res.redirect('/mitglieder');
  tx(() => {
    db.prepare('DELETE FROM fee_periods WHERE id = ?').run(p.id);
    db.prepare('DELETE FROM transactions WHERE source = ?').run(`memberfees:${p.id}`);
  });
  flash(req, 'success', `Beitragsperiode «${p.label}» inkl. Zahlungen gelöscht.`);
  res.redirect('/mitglieder');
});

// ---------- Zahlung erfassen ----------
router.post('/:id/zahlung', requireManage, (req, res) => {
  const m = db.prepare('SELECT * FROM members WHERE id = ?').get(Number(req.params.id));
  const p = db.prepare('SELECT * FROM fee_periods WHERE id = ?').get(Number(req.body.period_id));
  if (!m || !p) return res.status(404).render('error', { title: 'Nicht gefunden', message: 'Mitglied oder Periode nicht gefunden.' });
  const paid = req.body.present === '1';
  // Abweichender Betrag möglich (z.B. reduzierter Beitrag); sonst Standardbetrag der Periode
  const amount = parseAmount(str(req.body.amount, 30)) || p.amount_cents;
  tx(() => {
    if (paid) {
      db.prepare(
        `INSERT INTO member_payments (member_id, period_id, amount_cents, recorded_by) VALUES (?, ?, ?, ?)
         ON CONFLICT(member_id, period_id) DO UPDATE SET amount_cents = excluded.amount_cents, recorded_by = excluded.recorded_by`
      ).run(m.id, p.id, amount, req.user.id);
    } else {
      db.prepare('DELETE FROM member_payments WHERE member_id = ? AND period_id = ?').run(m.id, p.id);
    }
    syncMemberFees(p.id);
  });
  if (req.get('Accept') === 'application/json') {
    const s = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS sum FROM member_payments mp JOIN members m ON m.id = mp.member_id WHERE mp.period_id = ? AND m.active = 1').get(p.id);
    const row = db.prepare('SELECT paid_at FROM member_payments WHERE member_id = ? AND period_id = ?').get(m.id, p.id);
    return res.json({
      ok: true, on: paid, meta: paid ? `${fmtCHF(amount)} · ${fmtDateTime(row.paid_at)}` : '',
      counters: { 'paid-count': s.n, 'paid-meter': s.n, 'paid-sum': fmtCHF(s.sum) },
    });
  }
  res.redirect(`/mitglieder?periode=${p.id}#mitglied-${m.id}`);
});

// ---------- Mitglied bearbeiten ----------
router.get('/:id', requireManage, (req, res) => {
  const m = db.prepare('SELECT * FROM members WHERE id = ?').get(Number(req.params.id));
  if (!m) return res.status(404).render('error', { title: 'Nicht gefunden', message: 'Mitglied nicht gefunden.' });
  const payments = db
    .prepare(
      `SELECT p.label, mp.amount_cents, mp.paid_at FROM member_payments mp JOIN fee_periods p ON p.id = mp.period_id
       WHERE mp.member_id = ? ORDER BY mp.paid_at DESC`
    )
    .all(m.id);
  res.render('members/form', { title: m.name, m, payments });
});

router.post('/:id', requireManage, (req, res) => {
  const m = db.prepare('SELECT * FROM members WHERE id = ?').get(Number(req.params.id));
  if (!m) return res.status(404).render('error', { title: 'Nicht gefunden', message: 'Mitglied nicht gefunden.' });
  const name = str(req.body.name, 200);
  if (!name) {
    flash(req, 'error', 'Bitte gib einen Namen an.');
    return res.redirect(`/mitglieder/${m.id}`);
  }
  const active = [].concat(req.body.active).includes('1') ? 1 : 0;
  db.prepare('UPDATE members SET name = ?, email = ?, note = ?, active = ? WHERE id = ?')
    .run(name, str(req.body.email, 200) || null, str(req.body.note, 2000) || null, active, m.id);
  flash(req, 'success', 'Mitglied gespeichert.');
  res.redirect('/mitglieder');
});

router.post('/:id/loeschen', requireManage, (req, res) => {
  const m = db.prepare('SELECT * FROM members WHERE id = ?').get(Number(req.params.id));
  if (!m) return res.redirect('/mitglieder');
  const periods = db.prepare('SELECT period_id FROM member_payments WHERE member_id = ?').all(m.id).map((r) => r.period_id);
  tx(() => {
    db.prepare('DELETE FROM members WHERE id = ?').run(m.id);
    periods.forEach(syncMemberFees);
  });
  flash(req, 'success', `${m.name} gelöscht.`);
  res.redirect('/mitglieder');
});

module.exports = router;
