'use strict';
// Vereinsmitglieder und Mitgliederbeiträge (pro Beitragsperiode, z.B. «2026/27» oder «HS 2026»).
const express = require('express');
const { db, tx } = require('../db');
const { forbidden } = require('../middleware');
const { canManageMembers } = require('../permissions');
const { syncMemberFees } = require('../fees');
const { endSessions } = require('../session-store');
const { flash, str, parseAmount, centsToInput, toCsv, fmtDateTime, fmtCHF, today, isIsoDate, fmtDate, stamp, isStale, staleMessage } = require('../helpers');

const router = express.Router();

// Kategorien nach Art. 5 der Statuten
const MEMBER_TYPES = { ordentlich: 'Ordentliches Mitglied', assoziiert: 'Assoziiertes Mitglied', ausserordentlich: 'Ausserordentliches Mitglied' };
const memberType = (v) => (Object.hasOwn(MEMBER_TYPES, String(v)) ? String(v) : null);
router.use((req, res, next) => { res.locals.MEMBER_TYPES = MEMBER_TYPES; next(); });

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
       ORDER BY m.active DESC, m.last_name COLLATE NOCASE, m.first_name COLLATE NOCASE`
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
    applications: canManageMembers(req.user)
      ? db.prepare("SELECT * FROM applications WHERE status = 'neu' ORDER BY created_at").all()
      : [],
    stats: {
      total: active.length,
      paid: paid.length,
      paidSum: paid.reduce((s, m) => s + m.paid_cents, 0),
      extraordinary: active.filter((m) => m.member_type === 'ausserordentlich').length,
      associated: active.filter((m) => m.member_type === 'assoziiert').length,
      openSum: period ? (active.length - paid.length) * period.amount_cents : 0,
    },
  });
});

router.get('/export.csv', (req, res) => {
  const period = selectedPeriod(req, periodsList());
  const rows = memberRows(period, true);
  const csv = toCsv(
    ['Nachname', 'Vorname', 'Telefon', 'E-Mail', 'Mitgliedstyp', 'Eintritt', 'Aktiv', `Beitrag ${period ? period.label : ''} bezahlt`, 'Betrag CHF', 'Bezahlt am', 'Notiz'],
    rows.map((m) => [m.last_name || '', m.first_name || '', m.phone || '', m.email || '', MEMBER_TYPES[m.member_type], fmtDate(m.joined_at), m.active ? 'ja' : 'nein',
      m.paid_at ? 'ja' : 'nein', m.paid_at ? centsToInput(m.paid_cents) : '', fmtDateTime(m.paid_at), m.note || ''])
  );
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="mitglieder${period ? '-' + period.label.replace(/[^\w]+/g, '-') : ''}.csv"`);
  res.send(csv);
});

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Telefonnummer: +, Ziffern, Leerzeichen, / - ( ) und mindestens 7 Ziffern, z.B. «+41 79 123 45 67»
const isPhone = (s) => /^\+?[\d\s/().-]+$/.test(s) && (s.match(/\d/g) || []).length >= 7;
const cleanPhone = (s) => String(s || '').trim().replace(/\s+/g, ' ').slice(0, 40);
const fullName = (first, last) => [first, last].filter(Boolean).join(' ').slice(0, 200);

/**
 * Liest Vorname, Nachname, Telefon, E-Mail, Typ, Notiz aus einem Formular und prüft sie.
 * phoneOptional: bei bestehenden Mitgliedern, deren Nummer noch fehlt.
 */
function readMember(body, { phoneOptional = false } = {}) {
  const m = {
    first_name: str(body.first_name, 100),
    last_name: str(body.last_name, 100),
    phone: cleanPhone(body.phone),
    email: str(body.email, 200),
    note: str(body.note, 2000),
    member_type: memberType(body.member_type),
    joined_at: str(body.joined_at, 10) || today(),
  };
  let error = null;
  if (!m.first_name || !m.last_name) error = 'Bitte gib Vorname und Nachname an.';
  else if (!m.member_type) error = 'Bitte wähle, zu welcher Kategorie das Mitglied gehört.';
  else if (!m.phone && !phoneOptional) error = 'Bitte gib die Telefonnummer an.';
  else if (m.phone && !isPhone(m.phone)) error = 'Die Telefonnummer sieht ungültig aus (Beispiel: +41 79 123 45 67).';
  else if (m.email && !EMAIL_RE.test(m.email)) error = 'Die E-Mail-Adresse ist ungültig.';
  else if (!isIsoDate(m.joined_at)) error = 'Das Eintrittsdatum ist ungültig.';
  return { m, error };
}

/**
 * Liste einfügen, eine Person pro Zeile, Teile getrennt mit ; oder Tab (z.B. aus Excel kopiert):
 *   «Vorname; Nachname; Telefon; E-Mail»  – Reihenfolge von Telefon/E-Mail egal, beide optional.
 *   Steht irgendwo «assoziiert» oder «ausserordentlich», wird diese Kategorie gewählt, sonst «ordentlich».
 *   Ohne Trennzeichen («Anna Maria Muster») gilt das letzte Wort als Nachname.
 */
function parseLines(text) {
  return String(text || '')
    .split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 2000)
    .map((line) => {
      const all = line.split(/[;\t]/).map((p) => p.trim()).filter(Boolean);
      const isType = (p) => /^(ordentlich|ausserordentlich|assoz)\S*(\s+mitglied)?$/i.test(p);
      const typeText = all.length > 1 ? all.find(isType) : null;
      const parts = all.filter((p) => p !== typeText);
      const email = parts.find((p) => EMAIL_RE.test(p)) || null;
      const phone = parts.find((p) => p !== email && isPhone(p)) || null;
      const names = parts.filter((p) => p !== email && p !== phone);
      let first; let last;
      if (names.length >= 2) {
        [first, last] = names;
      } else {
        const words = (names[0] || '').split(/\s+/);
        last = words.length > 1 ? words.pop() : '';
        first = words.join(' ');
      }
      return {
        first_name: first.slice(0, 100), last_name: last.slice(0, 100),
        phone: phone ? cleanPhone(phone) : null, email,
        member_type: /^assoz/i.test(typeText || '') ? 'assoziiert' : /^ausser/i.test(typeText || '') ? 'ausserordentlich' : 'ordentlich',
      };
    })
    .filter((m) => m.first_name || m.last_name);
}

/** Wer austritt, verliert auch das Login. Vorstandskonten schaltet nur der Admin ab. Liefert einen Hinweis für die Meldung. */
function closeLogin(memberId) {
  const u = db.prepare('SELECT id, account_type FROM users WHERE member_id = ? AND active = 1').get(memberId);
  if (!u) return '';
  if (u.account_type === 'vorstand') return ' Achtung: Das Vorstandskonto ist noch aktiv, der Admin muss es separat deaktivieren.';
  db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(u.id);
  endSessions(u.id);
  return ' Das Login wurde ebenfalls deaktiviert.';
}

const backTo = (req) => `/mitgliederbereich/mitglieder${req.body.periode ? '?periode=' + Number(req.body.periode) : ''}`;

// Einzeln hinzufügen (mit getrennten Feldern)
router.post('/neu', requireManage, (req, res) => {
  const { m, error } = readMember(req.body);
  if (error) {
    flash(req, 'error', error);
    return res.redirect(backTo(req));
  }
  db.prepare('INSERT INTO members (name, first_name, last_name, phone, email, note, member_type, joined_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(fullName(m.first_name, m.last_name), m.first_name, m.last_name, m.phone, m.email || null, m.note || null, m.member_type, m.joined_at);
  flash(req, 'success', `${fullName(m.first_name, m.last_name)} hinzugefügt.`);
  res.redirect(backTo(req));
});

// Mehrere auf einmal (Liste einfügen)
router.post('/import', requireManage, (req, res) => {
  const list = parseLines(req.body.members);
  if (!list.length) {
    flash(req, 'error', 'Bitte gib mindestens eine Person ein.');
    return res.redirect(backTo(req));
  }
  const insert = db.prepare('INSERT INTO members (name, first_name, last_name, phone, email, member_type, joined_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  tx(() => list.forEach((m) => insert.run(fullName(m.first_name, m.last_name), m.first_name, m.last_name, m.phone, m.email, m.member_type, today())));
  const noPhone = list.filter((m) => !m.phone).length;
  flash(req, 'success', `${list.length} Mitglied(er) hinzugefügt.${noPhone ? ` Bei ${noPhone} fehlt noch die Telefonnummer. Sie sind in der Liste markiert.` : ''}`);
  res.redirect(backTo(req));
});

// ---------- Anmeldungen über «Mitglied werden» auf der öffentlichen Website ----------
function loadApplication(req, res) {
  const a = db.prepare("SELECT * FROM applications WHERE id = ? AND status = 'neu'").get(Number(req.params.aid));
  if (!a) {
    flash(req, 'error', 'Diese Anmeldung gibt es nicht mehr oder sie wurde schon bearbeitet.');
    res.redirect('/mitgliederbereich/mitglieder#anmeldungen');
  }
  return a;
}

router.post('/anmeldungen/:aid/uebernehmen', requireManage, (req, res) => {
  const a = loadApplication(req, res);
  if (!a) return;
  if (a.is_minor && req.body.guardian_ok !== '1') {
    flash(req, 'error', `${fullName(a.first_name, a.last_name)} ist noch nicht 18. Für die Aufnahme braucht es zuerst die Zustimmung der gesetzlichen Vertretung (Art. 7 der Statuten).`);
    return res.redirect('/mitgliederbereich/mitglieder#anmeldungen');
  }
  const note = [a.background, a.message, a.is_minor ? 'Unter 18 bei der Aufnahme, Zustimmung der gesetzlichen Vertretung liegt vor' : null].filter(Boolean).join(' / ').slice(0, 2000) || null;
  tx(() => {
    const info = db.prepare('INSERT INTO members (name, first_name, last_name, phone, email, note, member_type, joined_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(fullName(a.first_name, a.last_name), a.first_name, a.last_name, a.phone, a.email, note, memberType(req.body.member_type) || 'ordentlich', today());
    db.prepare("UPDATE applications SET status = 'uebernommen', handled_by = ?, handled_at = datetime('now'), member_id = ? WHERE id = ?")
      .run(req.user.id, info.lastInsertRowid, a.id);
  });
  flash(req, 'success', `${fullName(a.first_name, a.last_name)} ist jetzt in der Mitgliederliste.${a.phone ? '' : ' Die Telefonnummer fehlt noch.'}`);
  res.redirect('/mitgliederbereich/mitglieder#anmeldungen');
});

router.post('/anmeldungen/:aid/ablehnen', requireManage, (req, res) => {
  const a = loadApplication(req, res);
  if (!a) return;
  // Abgelehnte Anmeldungen werden gelöscht – keine Personendaten auf Vorrat
  db.prepare('DELETE FROM applications WHERE id = ?').run(a.id);
  flash(req, 'success', `Anmeldung von ${fullName(a.first_name, a.last_name)} gelöscht.`);
  res.redirect('/mitgliederbereich/mitglieder#anmeldungen');
});

// ---------- Beitragsperioden ----------
router.post('/perioden', requireManage, (req, res) => {
  const label = str(req.body.label, 40);
  const amount = parseAmount(str(req.body.amount, 30));
  if (!label || !amount) {
    flash(req, 'error', 'Bitte gib eine Bezeichnung (z.B. «2026/27») und einen Betrag an.');
    return res.redirect('/mitgliederbereich/mitglieder');
  }
  if (db.prepare('SELECT 1 FROM fee_periods WHERE label = ?').get(label)) {
    flash(req, 'error', `Die Periode «${label}» gibt es schon.`);
    return res.redirect('/mitgliederbereich/mitglieder');
  }
  const info = db.prepare('INSERT INTO fee_periods (label, amount_cents) VALUES (?, ?)').run(label, amount);
  flash(req, 'success', `Beitragsperiode «${label}» erstellt.`);
  res.redirect(`/mitgliederbereich/mitglieder?periode=${info.lastInsertRowid}`);
});

router.post('/perioden/:pid', requireManage, (req, res) => {
  const p = db.prepare('SELECT * FROM fee_periods WHERE id = ?').get(Number(req.params.pid));
  if (!p) return res.redirect('/mitgliederbereich/mitglieder');
  const label = str(req.body.label, 40);
  const amount = parseAmount(str(req.body.amount, 30));
  if (!label || !amount) {
    flash(req, 'error', 'Bitte gib eine Bezeichnung und einen Betrag an.');
    return res.redirect(`/mitgliederbereich/mitglieder?periode=${p.id}`);
  }
  if (db.prepare('SELECT 1 FROM fee_periods WHERE label = ? AND id != ?').get(label, p.id)) {
    flash(req, 'error', `Die Periode «${label}» gibt es schon.`);
    return res.redirect(`/mitgliederbereich/mitglieder?periode=${p.id}`);
  }
  db.prepare('UPDATE fee_periods SET label = ?, amount_cents = ? WHERE id = ?').run(label, amount, p.id);
  syncMemberFees(p.id);
  flash(req, 'success', 'Beitragsperiode gespeichert. Bereits erfasste Zahlungen behalten ihren Betrag.');
  res.redirect(`/mitgliederbereich/mitglieder?periode=${p.id}`);
});

router.post('/perioden/:pid/loeschen', requireManage, (req, res) => {
  const p = db.prepare('SELECT * FROM fee_periods WHERE id = ?').get(Number(req.params.pid));
  if (!p) return res.redirect('/mitgliederbereich/mitglieder');
  tx(() => {
    db.prepare('DELETE FROM fee_periods WHERE id = ?').run(p.id);
    db.prepare('DELETE FROM transactions WHERE source = ?').run(`memberfees:${p.id}`);
  });
  flash(req, 'success', `Beitragsperiode «${p.label}» inkl. Zahlungen gelöscht.`);
  res.redirect('/mitgliederbereich/mitglieder');
});

// ---------- Zahlung erfassen ----------
router.post('/:id/zahlung', requireManage, (req, res) => {
  const m = db.prepare('SELECT * FROM members WHERE id = ?').get(Number(req.params.id));
  const p = db.prepare('SELECT * FROM fee_periods WHERE id = ?').get(Number(req.body.period_id));
  if (!m || !p) return res.status(404).render('error', { title: 'Nicht gefunden', message: 'Mitglied oder Periode nicht gefunden.' });
  const paid = req.body.present === '1';
  // Abweichender Betrag möglich (z.B. reduzierter Beitrag); leer = Standardbetrag der Periode
  const amountText = str(req.body.amount, 30);
  const amount = amountText ? parseAmount(amountText) : p.amount_cents;
  if (paid && !amount) {
    flash(req, 'error', 'Ungültiger Betrag (Beispiel: 10 oder 12.50).');
    return res.redirect(`/mitgliederbereich/mitglieder/${m.id}`);
  }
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
  flash(req, 'success', paid ? `Zahlung von ${m.name} erfasst: ${fmtCHF(amount)} für ${p.label}.` : `Zahlung von ${m.name} für ${p.label} zurückgenommen.`);
  res.redirect(`/mitgliederbereich/mitglieder/${m.id}#beitrag-${p.id}`);
});

// ---------- Mitglied bearbeiten ----------
const memberStamp = (m) => stamp(m.first_name, m.last_name, m.phone, m.email, m.note, m.member_type, m.active, m.joined_at);

/** m: gespeichertes Mitglied, typed: noch nicht gespeicherte Eingaben */
function renderMember(res, m, typed = {}, seen = memberStamp(m)) {
  // Alle Beitragsperioden mit der Zahlung dieses Mitglieds (falls vorhanden)
  const payments = db
    .prepare(
      `SELECT p.id, p.label, p.amount_cents, mp.amount_cents AS paid_cents, mp.paid_at, u.display_name AS recorder
       FROM fee_periods p LEFT JOIN member_payments mp ON mp.period_id = p.id AND mp.member_id = ?
       LEFT JOIN users u ON u.id = mp.recorded_by ORDER BY p.created_at DESC, p.id DESC`
    )
    .all(m.id);
  res.render('members/form', { title: m.name, m, f: { ...m, ...typed }, seen, payments });
}

router.get('/:id', requireManage, (req, res) => {
  const m = db.prepare('SELECT * FROM members WHERE id = ?').get(Number(req.params.id));
  if (!m) return res.status(404).render('error', { title: 'Nicht gefunden', message: 'Mitglied nicht gefunden.' });
  renderMember(res, m);
});

router.post('/:id', requireManage, (req, res) => {
  const m = db.prepare('SELECT * FROM members WHERE id = ?').get(Number(req.params.id));
  if (!m) return res.status(404).render('error', { title: 'Nicht gefunden', message: 'Mitglied nicht gefunden.' });
  const { m: f, error } = readMember(req.body, { phoneOptional: !m.phone });
  const active = [].concat(req.body.active).includes('1') ? 1 : 0;
  if (!req.body.joined_at) f.joined_at = m.joined_at;
  const stale = !error && isStale(req, memberStamp(m)) ? staleMessage('Dieses Mitglied', {
    Vorname: [m.first_name, f.first_name], Nachname: [m.last_name, f.last_name], Telefon: [m.phone, f.phone], 'E-Mail': [m.email, f.email],
    Mitgliedstyp: [MEMBER_TYPES[m.member_type], MEMBER_TYPES[f.member_type]], Eintritt: [fmtDate(m.joined_at), fmtDate(f.joined_at)],
    Notiz: [m.note, f.note], Aktiv: [m.active ? 'ja' : 'nein', active ? 'ja' : 'nein'],
  }) : null;
  if (error || stale) {
    res.locals.flash = [{ type: 'error', message: error || stale }];
    res.status(error ? 400 : 409);
    return renderMember(res, m, { ...f, active }, stale ? memberStamp(m) : str(req.body.seen, 40) || memberStamp(m));
  }
  db.prepare('UPDATE members SET name = ?, first_name = ?, last_name = ?, phone = ?, email = ?, note = ?, member_type = ?, active = ?, joined_at = ? WHERE id = ?')
    .run(fullName(f.first_name, f.last_name), f.first_name, f.last_name, f.phone || null, f.email || null, f.note || null, f.member_type, active, f.joined_at, m.id);
  // Neuer Name (z.B. nach Heirat): den Anzeigenamen des Logins mitziehen – ausser die Person hat sich selbst einen anderen gegeben
  const newName = fullName(f.first_name, f.last_name);
  if (newName !== m.name) {
    db.prepare('UPDATE users SET display_name = ? WHERE member_id = ? AND display_name = ?').run(newName, m.id, m.name);
  }
  const login = m.active && !active ? closeLogin(m.id) : '';
  flash(req, 'success', `${newName} gespeichert.${login}`);
  res.redirect('/mitgliederbereich/mitglieder');
});

router.post('/:id/loeschen', requireManage, (req, res) => {
  const m = db.prepare('SELECT * FROM members WHERE id = ?').get(Number(req.params.id));
  if (!m) return res.redirect('/mitgliederbereich/mitglieder');
  const periods = db.prepare('SELECT period_id FROM member_payments WHERE member_id = ?').all(m.id).map((r) => r.period_id);
  const login = closeLogin(m.id);
  tx(() => {
    db.prepare('DELETE FROM members WHERE id = ?').run(m.id);
    periods.forEach(syncMemberFees);
  });
  flash(req, 'success', `${m.name} gelöscht.${login}`);
  res.redirect('/mitgliederbereich/mitglieder');
});

module.exports = router;
