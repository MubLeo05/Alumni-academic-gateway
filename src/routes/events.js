'use strict';
const express = require('express');
const path = require('node:path');
const { db, tx, UPLOAD_DIR } = require('../db');
const { forbidden, withUploads } = require('../middleware');
const S = require('../settlement');
const { eventRefunds } = require('../refunds');
const {
  flash, str, isIsoDate, today, toCsv, fmtDate, fmtDateTime, fmtCHF, parseAmount, centsToInput, removeFile, stamp, isStale, staleMessage,
} = require('../helpers');
const { syncEventFees, eventFeeTx } = require('../fees');
const { canApproveEventFees, isAdmin } = require('../permissions');
const { budgetStats } = require('../budgets');
const Q = require('../questions');
const { eventStatement } = require('../statement');
const Sig = require('../signatures');
const Photos = require('../photos');
const { guestMembers } = require('../identity');

const router = express.Router();

function loadEvent(req, res) {
  const e = db
    .prepare(
      `SELECT e.*, u.display_name AS creator, c.display_name AS closed_by_name,
              ap.display_name AS approved_praes_name, aq.display_name AS approved_quaestor_name
       FROM events e
       LEFT JOIN users u ON u.id = e.created_by
       LEFT JOIN person_names c ON c.id = e.closed_by
       LEFT JOIN person_names ap ON ap.id = e.approved_praes_by
       LEFT JOIN person_names aq ON aq.id = e.approved_quaestor_by
       WHERE e.id = ?`
    )
    .get(Number(req.params.id));
  if (!e) res.status(404).render('error', { title: 'Nicht gefunden', message: 'Event nicht gefunden.' });
  return e;
}

const { canManageAllEvents } = require('../permissions');

function canManage(user, e) {
  return canManageAllEvents(user) || e.created_by === user.id;
}

router.get('/', (req, res) => {
  const events = db
    .prepare(
      `SELECT e.*,
              (SELECT COUNT(*) FROM guests g WHERE g.event_id = e.id) AS guest_count,
              (SELECT COUNT(*) FROM guests g WHERE g.event_id = e.id AND g.checked_in_at IS NOT NULL) AS present_count
       FROM events e ORDER BY e.date DESC`
    )
    .all();
  const t = today();
  res.render('events/index', {
    title: 'Events & Anwesenheit',
    upcoming: events.filter((e) => e.date >= t).reverse(),
    past: events.filter((e) => e.date < t),
  });
});

router.get('/neu', (req, res) => {
  res.render('events/form', { title: 'Neues Event', e: { date: today() }, isNew: true });
});

function readEvent(req) {
  const e = {
    name: str(req.body.name, 200),
    date: str(req.body.date, 10),
    location: str(req.body.location, 200),
    description: str(req.body.description, 5000),
    fee: str(req.body.fee, 30),
    // Öffentliche Website: Event anzeigen und mit welchem Text (die interne Beschreibung bleibt intern)
    is_public: [].concat(req.body.is_public).includes('1') ? 1 : 0,
    public_text: str(req.body.public_text, 3000),
    signup_open: [].concat(req.body.signup_open).includes('1') ? 1 : 0,
    signup_until: str(req.body.signup_until, 10) || null,
    share_with_school: [].concat(req.body.share_with_school).includes('1') ? 1 : 0,
  };
  // Teilnahmebeitrag pro Person (leer oder 0 = gratis)
  e.fee_cents = e.fee === '' || /^0+([.,]0+)?$/.test(e.fee) ? 0 : parseAmount(e.fee);
  const error = !e.name ? 'Bitte gib einen Namen an.' : !isIsoDate(e.date) ? 'Bitte gib ein gültiges Datum ein.'
    : e.fee_cents === null ? 'Ungültiger Teilnahmebeitrag (Beispiel: 15 oder 12.50).'
    : e.signup_open && !e.is_public ? 'Für die Anmeldung über die Website muss das Event auch auf der öffentlichen Website gezeigt werden.'
    : e.signup_until && !isIsoDate(e.signup_until) ? 'Die Anmeldefrist ist kein gültiges Datum.'
    : e.signup_until && e.signup_until > e.date ? 'Die Anmeldefrist kann nicht nach dem Event sein.' : null;
  return { e, error };
}

router.post('/neu', (req, res) => {
  const { e, error } = readEvent(req);
  if (error) {
    res.locals.flash = [{ type: 'error', message: error }];
    return res.status(400).render('events/form', { title: 'Neues Event', e, isNew: true });
  }
  const info = db
    .prepare('INSERT INTO events (name, date, location, description, fee_cents, is_public, public_text, signup_open, signup_until, share_with_school, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(e.name, e.date, e.location || null, e.description || null, e.fee_cents, e.is_public, e.public_text || null, e.signup_open, e.signup_until, e.share_with_school, req.user.id);
  flash(req, 'success', 'Event erstellt. Jetzt kannst du die Gästeliste erfassen.');
  res.redirect(`/mitgliederbereich/events/${info.lastInsertRowid}`);
});

router.get('/:id', (req, res) => {
  const e = loadEvent(req, res);
  if (!e) return;
  const guests = db
    .prepare(
      `SELECT g.*, u.display_name AS checker FROM guests g LEFT JOIN users u ON u.id = g.checked_in_by
       WHERE g.event_id = ? ORDER BY g.name COLLATE NOCASE`
    )
    .all(e.id);
  const polls = db.prepare('SELECT id, title, closed_at FROM polls WHERE event_id = ? ORDER BY created_at DESC').all(e.id);
  const money = db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN kind = 'einnahme' THEN amount_cents END), 0) AS income,
              COALESCE(SUM(CASE WHEN kind = 'ausgabe' THEN amount_cents END), 0) AS expenses
       FROM transactions WHERE event_id = ? AND status = 'genehmigt'`
    )
    .get(e.id);
  const answers = Q.answersFor(e.id);
  const statement = eventStatement(e);
  const signatures = e.closed_at ? Sig.signaturesFor(e, statement) : [];
  res.render('events/show', {
    answers, questions: Q.questionStats(e.id, answers), refunds: eventRefunds(e.id),
    isPast: e.date <= today(), recapPhotos: Photos.eventPhotos(e.id), teaser: Photos.teaserPhoto(e.id),
    title: e.name, e, guests, polls, money,
    budgets: budgetStats('WHERE b.event_id = ?', [e.id]),
    present: guests.filter((g) => g.checked_in_at).length,
    signupExpired: !!e.signup_until && e.signup_until < today(),
    committedCount: guests.filter((g) => g.committed_at).length,
    // Gleicher Name mehrmals auf der Liste (z.B. doppelt angemeldet) – nur ein Hinweis, gelöscht wird nichts
    memberOf: guestMembers(guests),
    duplicates: new Set(guests.map((g) => g.name.trim().toLowerCase()).filter((n, i, all) => all.indexOf(n) !== i)),
    paidCount: guests.filter((g) => g.paid_at).length,
    paidSum: guests.reduce((s, g) => s + (g.paid_at ? g.paid_cents : 0), 0),
    canManage: canManage(req.user, e),
    feeTx: eventFeeTx(e.id),
    canApproveFees: canApproveEventFees(req.user),
    files: db
      .prepare(
        `SELECT f.*, u.display_name AS uploader FROM event_files f LEFT JOIN users u ON u.id = f.uploaded_by
         WHERE f.event_id = ? ORDER BY f.created_at DESC, f.id DESC`
      )
      .all(e.id),
    // Abrechnung
    preview: e.closed_at ? [] : S.previewSettlement(e.id),
    outside: S.outsideSettlement(e.id),
    openReceipts: S.openReceiptsCount(e.id), openIncome: S.openIncome(e.id), releaseStamp: Sig.releaseStamp(e, statement),
    settlements: e.closed_at ? S.settlementRows(e.id) : [],
    approval: S.approvalState(e),
    canClose: S.canCloseEvent(req.user),
    canApprovePraes: S.canApprovePraesidium(req.user),
    canApproveQuaestor: S.canApproveQuaestor(req.user),
    signatures, mySignature: signatures.find((x) => x.user_id === req.user.id) || null,
    signSize: { width: Sig.WIDTH, height: Sig.HEIGHT },
  });
});

// ---------- Abschluss und Abrechnung ----------
// Schlussabrechnung zum Drucken / als PDF speichern – wird jederzeit aus den Buchungen erstellt (vor dem Abschluss als Entwurf)
router.get('/:id/schlussabrechnung', (req, res) => {
  const e = loadEvent(req, res);
  if (!e) return;
  const s = eventStatement(e);
  res.render('events/statement', { title: `Abrechnung ${e.name}`, e, s, signatures: Sig.signaturesFor(e, s) });
});

router.post('/:id/abschliessen', (req, res) => {
  const e = loadEvent(req, res);
  if (!e) return;
  if (!S.canCloseEvent(req.user)) return forbidden(res);
  if (e.closed_at) return res.redirect(`/mitgliederbereich/events/${e.id}#abrechnung`);
  const open = S.openReceiptsCount(e.id);
  if (open) {
    flash(req, 'error', `Es gibt noch ${open} ungeprüfte Quittung(en) zu diesem Event. Der Quästor muss sie zuerst genehmigen oder ablehnen.`);
    return res.redirect(`/mitgliederbereich/events/${e.id}#abrechnung`);
  }
  const income = S.openIncome(e.id);
  if (income) {
    flash(req, 'error', `Teilnahmebeiträge oder andere Einnahmen von ${fmtCHF(income)} sind noch nicht genehmigt und würden in der Abrechnung fehlen. Bitte zuerst genehmigen.`);
    return res.redirect(`/mitgliederbereich/events/${e.id}#abrechnung`);
  }
  S.closeEvent(e.id, req.user.id);
  flash(req, 'success', 'Event abgeschlossen. Die Abrechnung ist erstellt (Knopf «Abrechnung (PDF)»). Jetzt müssen Präsidium und Quästor sie freigeben.');
  res.redirect(`/mitgliederbereich/events/${e.id}#abrechnung`);
});

router.post('/:id/oeffnen', (req, res) => {
  const e = loadEvent(req, res);
  if (!e) return;
  if (!S.canCloseEvent(req.user)) return forbidden(res);
  const paidOut = S.settlementRows(e.id).filter((s) => s.paid_out_at);
  // Wurde schon Geld überwiesen, darf nur noch der Admin wieder öffnen. Bereits überwiesene Beträge bleiben
  // bei den Quittungen als «überwiesen» vermerkt und werden beim nächsten Abschluss nicht nochmals ausbezahlt.
  if (paidOut.length && !isAdmin(req.user)) {
    flash(req, 'error', 'Es wurde bereits Geld überwiesen. Nur der Admin kann dieses Event noch einmal öffnen.');
    return res.redirect(`/mitgliederbereich/events/${e.id}#abrechnung`);
  }
  S.reopenEvent(e.id);
  console.log(`[Event] «${e.name}» wieder geöffnet von ${(req.impersonator || req.user).username}${paidOut.length ? ` (${paidOut.length} Überweisung(en) bestanden schon)` : ''}`);
  flash(req, 'success', paidOut.length
    ? 'Event wieder geöffnet. Freigaben wurden zurückgesetzt. Schon überwiesene Beträge bleiben als überwiesen vermerkt und werden beim nächsten Abschluss nicht nochmals ausbezahlt.'
    : 'Event wieder geöffnet. Die Abrechnung und die Freigaben wurden zurückgesetzt.');
  res.redirect(`/mitgliederbereich/events/${e.id}#abrechnung`);
});

const STALE_RELEASE = 'Die Abrechnung hat sich geändert, während du sie offen hattest. Bitte schau sie nochmals an und gib sie dann frei.';
const NO_DRAWING = 'Bitte unterschreibe zuerst im Feld, mit dem Finger oder der Maus.';

router.post('/:id/freigeben', (req, res) => {
  const e = loadEvent(req, res);
  if (!e) return;
  if (!e.closed_at) return res.redirect(`/mitgliederbereich/events/${e.id}`);
  const role = req.body.rolle === 'quaestor' ? 'quaestor' : 'praes';
  const allowed = role === 'quaestor' ? S.canApproveQuaestor(req.user) : S.canApprovePraesidium(req.user);
  if (!allowed) return forbidden(res);
  // Vier-Augen-Prinzip: dieselbe Person darf nicht beide Freigaben geben
  const other = role === 'quaestor' ? e.approved_praes_by : e.approved_quaestor_by;
  if (other === req.user.id) {
    flash(req, 'error', 'Du hast die andere Freigabe schon gegeben. Die zweite Freigabe muss eine andere Person machen.');
    return res.redirect(`/mitgliederbereich/events/${e.id}#abrechnung`);
  }
  const undo = req.body.undo === '1';
  // Freigabe zurückziehen geht nur, solange noch nichts überwiesen wurde
  if (undo && S.settlementRows(e.id).some((s) => s.paid_out_at)) {
    flash(req, 'error', 'Es wurde bereits Geld überwiesen; die Freigabe kann nicht mehr zurückgezogen werden.');
    return res.redirect(`/mitgliederbereich/events/${e.id}#abrechnung`);
  }
  // Freigeben heisst auch unterschreiben. Nur in der «Ansicht als …» (Testphase) geht die Freigabe ohne Unterschrift,
  // weil niemand für andere unterschreiben darf.
  const drawing = undo || req.impersonator ? null : Sig.parseDrawing(req.body.drawing);
  if (!undo && !req.impersonator && !drawing) {
    flash(req, 'error', NO_DRAWING);
    return res.redirect(`/mitgliederbereich/events/${e.id}#abrechnung`);
  }
  const statement = eventStatement(e);
  if (!undo && isStale(req, Sig.releaseStamp(e, statement))) {
    flash(req, 'error', STALE_RELEASE);
    return res.redirect(`/mitgliederbereich/events/${e.id}#abrechnung`);
  }
  const previous = e[`approved_${role}_by`];
  tx(() => {
    db.prepare(
      `UPDATE events SET approved_${role}_by = ?, approved_${role}_at = ${undo ? 'NULL' : "datetime('now')"} WHERE id = ?`
    ).run(undo ? null : req.user.id, e.id);
    if (previous && (undo || previous !== req.user.id)) Sig.removeSignature(e.id, previous);
    if (drawing) Sig.saveSignature(e, statement, req.user, drawing);
  });
  flash(req, 'success', undo ? 'Freigabe und Unterschrift zurückgezogen.'
    : `Freigabe ${role === 'quaestor' ? 'durch den Quästor' : 'durch das Präsidium'} erteilt${drawing ? ' und unterschrieben' : ' (ohne Unterschrift, weil du als andere Person unterwegs bist)'}.`);
  res.redirect(`/mitgliederbereich/events/${e.id}#abrechnung`);
});

// Nachträglich unterschreiben: nur wer freigegeben hat, z.B. nochmals nach einer Änderung an der Abrechnung
router.post('/:id/unterschreiben', (req, res) => {
  const e = loadEvent(req, res);
  if (!e) return;
  if (req.impersonator || !e.closed_at || !Sig.isApprover(e, req.user.id)) return forbidden(res);
  const drawing = Sig.parseDrawing(req.body.drawing);
  const statement = eventStatement(e);
  if (!drawing) flash(req, 'error', NO_DRAWING);
  else if (isStale(req, Sig.releaseStamp(e, statement))) flash(req, 'error', STALE_RELEASE);
  else {
    Sig.saveSignature(e, statement, req.user, drawing);
    flash(req, 'success', 'Danke, deine Unterschrift steht jetzt in der Abrechnung.');
  }
  res.redirect(`/mitgliederbereich/events/${e.id}#abrechnung`);
});

function loadSettlement(req, res, e) {
  const s = db.prepare('SELECT * FROM event_settlements WHERE event_id = ? AND user_id = ?').get(e.id, Number(req.params.uid));
  if (!s) res.status(404).render('error', { title: 'Nicht gefunden', message: 'Abrechnung nicht gefunden.' });
  return s;
}

// Abrechnung des Vereins: alle offenen Überweisungen auf einmal markieren
router.post('/:id/abrechnung/alle-ueberwiesen', (req, res) => {
  const e = loadEvent(req, res);
  if (!e) return;
  if (!S.canFinance(req.user)) return forbidden(res);
  const open = S.settlementRows(e.id).filter((s) => !s.paid_out_at);
  if (!S.approvalState(e).complete) flash(req, 'error', 'Die Abrechnung muss zuerst vom Präsidium und vom Quästor freigegeben werden.');
  else if (!open.length) flash(req, 'error', 'Es ist schon alles überwiesen.');
  else {
    open.forEach((s) => S.markPaidOut(e.id, s.user_id, req.user.id));
    flash(req, 'success', `${open.length} Überweisungen markiert. Die Personen können den Erhalt jetzt bestätigen.`);
  }
  res.redirect(`/mitgliederbereich/events/${e.id}#abrechnung`);
});

router.post('/:id/abrechnung/:uid/ueberwiesen', (req, res) => {
  const e = loadEvent(req, res);
  if (!e) return;
  if (!S.canFinance(req.user)) return forbidden(res);
  const s = loadSettlement(req, res, e);
  if (!s) return;
  if (req.body.undo === '1') {
    if (s.confirmed_at) {
      flash(req, 'error', 'Der Erhalt wurde schon bestätigt; die Überweisung kann nicht mehr zurückgesetzt werden.');
    } else {
      S.undoPaidOut(e.id, s.user_id);
      flash(req, 'success', 'Überweisung zurückgesetzt.');
    }
    return res.redirect(`/mitgliederbereich/events/${e.id}#abrechnung`);
  }
  if (!S.approvalState(e).complete) {
    flash(req, 'error', 'Die Abrechnung muss zuerst vom Präsidium und vom Quästor freigegeben werden.');
    return res.redirect(`/mitgliederbereich/events/${e.id}#abrechnung`);
  }
  if (S.markPaidOut(e.id, s.user_id, req.user.id)) flash(req, 'success', 'Als überwiesen markiert. Die Person kann den Erhalt jetzt bestätigen.');
  else flash(req, 'info', 'Diese Überweisung war schon markiert. Es wurde nichts geändert.');
  res.redirect(`/mitgliederbereich/events/${e.id}#abrechnung`);
});

router.post('/:id/abrechnung/:uid/bestaetigen', (req, res) => {
  const e = loadEvent(req, res);
  if (!e) return;
  const s = loadSettlement(req, res, e);
  if (!s) return;
  if (s.user_id !== req.user.id) return forbidden(res); // nur die Person selbst
  const back = { start: '/mitgliederbereich', finanzen: '/mitgliederbereich/finanzen' }[String(req.body.back)] || `/mitgliederbereich/events/${e.id}#abrechnung`;
  if (!s.paid_out_at) {
    flash(req, 'error', 'Der Betrag wurde noch nicht als überwiesen markiert.');
    return res.redirect(back);
  }
  db.prepare("UPDATE event_settlements SET confirmed_at = datetime('now') WHERE event_id = ? AND user_id = ?").run(e.id, s.user_id);
  flash(req, 'success', 'Danke! Du hast den Erhalt bestätigt.');
  res.redirect(back);
});

// ---------- Dateiablage ----------
router.post('/:id/dateien', withUploads('files'), (req, res) => {
  const e = loadEvent(req, res);
  if (!e) { (req.files || []).forEach((f) => removeFile(f.path)); return; }
  if (req.uploadError || !(req.files || []).length) {
    flash(req, 'error', req.uploadError || 'Bitte wähle mindestens eine Datei aus.');
    return res.redirect(`/mitgliederbereich/events/${e.id}#dateien`);
  }
  const insert = db.prepare('INSERT INTO event_files (event_id, filename, original_name, size_bytes, uploaded_by) VALUES (?, ?, ?, ?, ?)');
  tx(() => req.files.forEach((f) => insert.run(e.id, f.filename, f.originalname.slice(0, 200), f.size, req.user.id)));
  flash(req, 'success', req.files.length === 1 ? `«${req.files[0].originalname}» hochgeladen.` : `${req.files.length} Dateien hochgeladen.`);
  res.redirect(`/mitgliederbereich/events/${e.id}#dateien`);
});

// Herunterladen unter dem ursprünglichen Dateinamen
router.get('/:id/dateien/:fid', (req, res) => {
  const f = db.prepare('SELECT * FROM event_files WHERE id = ? AND event_id = ?').get(Number(req.params.fid), Number(req.params.id));
  if (!f) return res.status(404).render('error', { title: 'Nicht gefunden', message: 'Datei nicht gefunden.' });
  const missing = (err) => { if (err && !res.headersSent) res.removeHeader('Content-Disposition'), res.status(404).render('error', { title: 'Nicht gefunden', message: 'Diese Datei fehlt.' }); };
  const inline = /\.(pdf|jpe?g|png|webp|gif)$/i.test(f.filename);
  if (inline) {
    res.set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(f.original_name)}`);
    return res.sendFile(path.join(UPLOAD_DIR, f.filename), missing);
  }
  res.download(path.join(UPLOAD_DIR, f.filename), f.original_name, missing);
});

router.post('/:id/dateien/:fid/loeschen', (req, res) => {
  const e = loadEvent(req, res);
  if (!e) return;
  const f = db.prepare('SELECT * FROM event_files WHERE id = ? AND event_id = ?').get(Number(req.params.fid), e.id);
  if (!f) return res.redirect(`/mitgliederbereich/events/${e.id}#dateien`);
  if (!(canManage(req.user, e) || f.uploaded_by === req.user.id)) return forbidden(res);
  db.prepare('DELETE FROM event_files WHERE id = ?').run(f.id);
  removeFile(path.join(UPLOAD_DIR, f.filename));
  flash(req, 'success', `«${f.original_name}» gelöscht.`);
  res.redirect(`/mitgliederbereich/events/${e.id}#dateien`);
});

const EVENT_FIELDS = ['name', 'date', 'location', 'description', 'fee_cents', 'is_public', 'public_text', 'signup_open', 'signup_until', 'share_with_school'];
const eventStamp = (e) => stamp(EVENT_FIELDS.map((k) => e[k]));

router.get('/:id/bearbeiten', (req, res) => {
  const e = loadEvent(req, res);
  if (!e) return;
  if (!canManage(req.user, e)) return forbidden(res);
  res.render('events/form', { title: 'Event bearbeiten', e: { ...e, fee: e.fee_cents ? centsToInput(e.fee_cents) : '' }, isNew: false, seen: eventStamp(e) });
});

router.post('/:id/bearbeiten', (req, res) => {
  const existing = loadEvent(req, res);
  if (!existing) return;
  if (!canManage(req.user, existing)) return forbidden(res);
  const { e, error } = readEvent(req);
  const yesNo = (v) => (v ? 'ja' : 'nein');
  const stale = !error && isStale(req, eventStamp(existing)) ? staleMessage('Dieses Event', {
    Name: [existing.name, e.name], Datum: [fmtDate(existing.date), fmtDate(e.date)], Ort: [existing.location, e.location],
    Beitrag: [fmtCHF(existing.fee_cents), fmtCHF(e.fee_cents)], Beschreibung: [existing.description, e.description],
    'Auf der Website': [yesNo(existing.is_public), yesNo(e.is_public)], 'Anmeldung offen': [yesNo(existing.signup_open), yesNo(e.signup_open)],
    Anmeldefrist: [fmtDate(existing.signup_until), fmtDate(e.signup_until)], 'Öffentlicher Text': [existing.public_text, e.public_text],
    'Namen an die Schule': [yesNo(existing.share_with_school), yesNo(e.share_with_school)],
  }) : null;
  if (error || stale) {
    res.locals.flash = [{ type: 'error', message: error || stale }];
    return res.status(error ? 400 : 409).render('events/form', {
      title: 'Event bearbeiten', e: { ...existing, ...e }, isNew: false, seen: stale ? eventStamp(existing) : str(req.body.seen, 40) || eventStamp(existing),
    });
  }
  db.prepare(
    'UPDATE events SET name = ?, date = ?, location = ?, description = ?, fee_cents = ?, is_public = ?, public_text = ?, signup_open = ?, signup_until = ?, share_with_school = ? WHERE id = ?'
  ).run(e.name, e.date, e.location || null, e.description || null, e.fee_cents, e.is_public, e.public_text || null, e.signup_open, e.signup_until, e.share_with_school, existing.id);
  syncEventFees(existing.id); // Name/Datum der Sammelbuchung nachführen
  flash(req, 'success', 'Event gespeichert.');
  res.redirect(`/mitgliederbereich/events/${existing.id}`);
});

router.post('/:id/loeschen', (req, res) => {
  const e = loadEvent(req, res);
  if (!e) return;
  if (!canManageAllEvents(req.user)) return forbidden(res);
  if (e.closed_at) {
    flash(req, 'error', 'Dieses Event ist abgeschlossen. Mit dem Löschen gingen Abrechnung, Freigaben und Unterschriften verloren. Die Präsidentin oder der Admin muss es zuerst wieder öffnen.');
    return res.redirect(`/mitgliederbereich/events/${e.id}#abrechnung`);
  }
  const files = db.prepare('SELECT filename FROM event_files WHERE event_id = ?').all(e.id);
  const photos = Photos.allEventPhotos(e.id);
  tx(() => {
    db.prepare('DELETE FROM transactions WHERE source = ?').run(`eventfees:${e.id}`);
    db.prepare('DELETE FROM events WHERE id = ?').run(e.id);
  });
  files.forEach((f) => removeFile(path.join(UPLOAD_DIR, f.filename)));
  Photos.removeEventPhotoFiles(photos);
  flash(req, 'success', `Event «${e.name}» gelöscht.`);
  res.redirect('/mitgliederbereich/events');
});

// ---------- Titelbild der Ankündigung ----------
router.post('/:id/titelbild', withUploads('files'), (req, res) => {
  const cleanup = () => (req.files || []).forEach((f) => removeFile(f.path));
  const e = loadManaged(req, res);
  if (!e) return cleanup();
  let error = req.uploadError || (!(req.files || []).length ? 'Bitte wähle ein Bild aus.' : null);
  if (!error) error = Photos.setTeaser(e, req.files[0], req.user.id);
  cleanup();
  flash(req, error ? 'error' : 'success', error || 'Titelbild gespeichert.');
  res.redirect(`/mitgliederbereich/events/${e.id}#titelbild`);
});

router.post('/:id/titelbild/loeschen', (req, res) => {
  const e = loadManaged(req, res);
  if (!e) return;
  const t = Photos.teaserPhoto(e.id);
  if (t && Photos.deletePhoto(t.id, e.id)) flash(req, 'success', 'Titelbild entfernt.');
  res.redirect(`/mitgliederbereich/events/${e.id}#titelbild`);
});

// ---------- Rückblick (Beitrag mit Text und Fotos) ----------
router.post('/:id/rueckblick', (req, res) => {
  const e = loadManaged(req, res);
  if (!e) return;
  const text = str(req.body.recap_text, 6000).replace(/\r\n/g, '\n');
  const wanted = req.body.publish === '1';
  const error = !wanted ? null
    : e.date > today() ? 'Den Rückblick kannst du erst nach dem Anlass veröffentlichen.'
      : !text ? 'Bitte schreib noch einen Text, bevor du den Rückblick veröffentlichst.'
        : !Photos.eventPhotos(e.id).length ? 'Bitte lade noch mindestens ein Foto hoch, bevor du den Rückblick veröffentlichst.' : null;
  const publish = wanted && !error ? 1 : 0;
  db.prepare('UPDATE events SET recap_text = ?, recap_published = ? WHERE id = ?').run(text || null, publish, e.id);
  if (error) flash(req, 'error', `${error} Der Text ist gespeichert, aber nicht öffentlich.`);
  else flash(req, 'success', publish ? 'Rückblick ist jetzt auf der öffentlichen Website.' : 'Rückblick gespeichert. Er ist nicht öffentlich.');
  res.redirect(`/mitgliederbereich/events/${e.id}#rueckblick`);
});

router.post('/:id/rueckblick/fotos', withUploads('files'), (req, res) => {
  const cleanup = () => (req.files || []).forEach((f) => removeFile(f.path));
  const e = loadManaged(req, res);
  if (!e) return cleanup();
  if (req.uploadError || !(req.files || []).length) {
    cleanup();
    flash(req, 'error', req.uploadError || 'Bitte wähle mindestens ein Foto aus.');
  } else {
    const { added, problems } = Photos.addEventPhotos(e, req.files, req.user.id);
    if (added) flash(req, 'success', added === 1 ? 'Ein Foto hochgeladen.' : `${added} Fotos hochgeladen.`);
    problems.slice(0, 5).forEach((p) => flash(req, 'error', p));
  }
  res.redirect(`/mitgliederbereich/events/${e.id}#rueckblick`);
});

router.post('/:id/rueckblick/fotos/:pid/titelbild', (req, res) => {
  const e = loadManaged(req, res);
  if (!e) return;
  Photos.setCover(e.id, Number(req.params.pid));
  flash(req, 'success', 'Titelbild geändert.');
  res.redirect(`/mitgliederbereich/events/${e.id}#rueckblick`);
});

router.post('/:id/rueckblick/fotos/:pid/loeschen', (req, res) => {
  const e = loadManaged(req, res);
  if (!e) return;
  if (Photos.deletePhoto(Number(req.params.pid), e.id)) flash(req, 'success', 'Foto entfernt.');
  res.redirect(`/mitgliederbereich/events/${e.id}#rueckblick`);
});

// ---------- Zusatzfragen für die Anmeldung über die Website ----------
function loadManaged(req, res) {
  const e = loadEvent(req, res);
  if (!e) return null;
  if (!canManage(req.user, e)) { forbidden(res); return null; }
  return e;
}

router.post('/:id/fragen', (req, res) => {
  const e = loadManaged(req, res);
  if (!e) return;
  const q = Q.readQuestion(req.body);
  const error = q.error || (Q.questionsFor(e.id).length >= Q.MAX_QUESTIONS ? `Es sind höchstens ${Q.MAX_QUESTIONS} Fragen pro Event möglich.` : null);
  if (error) flash(req, 'error', error);
  else {
    db.prepare('INSERT INTO event_questions (event_id, label, options, required) VALUES (?, ?, ?, ?)').run(e.id, q.label, q.options, q.required);
    flash(req, 'success', 'Frage hinzugefügt. Sie erscheint jetzt im Anmeldeformular.');
  }
  res.redirect(`/mitgliederbereich/events/${e.id}#fragen`);
});

router.post('/:id/fragen/:qid', (req, res) => {
  const e = loadManaged(req, res);
  if (!e) return;
  const q = Q.readQuestion(req.body);
  if (q.error) flash(req, 'error', q.error);
  else {
    db.prepare('UPDATE event_questions SET label = ?, options = ?, required = ? WHERE id = ? AND event_id = ?')
      .run(q.label, q.options, q.required, Number(req.params.qid), e.id);
    flash(req, 'success', 'Frage gespeichert.');
  }
  res.redirect(`/mitgliederbereich/events/${e.id}#fragen`);
});

router.post('/:id/fragen/:qid/loeschen', (req, res) => {
  const e = loadManaged(req, res);
  if (!e) return;
  db.prepare('DELETE FROM event_questions WHERE id = ? AND event_id = ?').run(Number(req.params.qid), e.id);
  flash(req, 'success', 'Frage gelöscht.');
  res.redirect(`/mitgliederbereich/events/${e.id}#fragen`);
});

// ---------- Gästeliste ----------
/** Eine Zeile pro Gast: "Name" oder "Name; E-Mail" oder "Name, E-Mail" */
function parseGuestLines(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 2000)
    .map((line) => {
      const parts = line.split(/[;\t]|,(?=[^,]*@)/).map((p) => p.trim());
      const email = parts.find((p) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p)) || null;
      const name = parts.filter((p) => p && p !== email).join(' ').slice(0, 200);
      return { name, email };
    })
    .filter((g) => g.name);
}

router.post('/:id/gaeste', (req, res) => {
  const e = loadEvent(req, res);
  if (!e) return;
  const guests = parseGuestLines(typeof req.body.guests === 'string' ? req.body.guests : '');
  if (!guests.length) {
    flash(req, 'error', 'Bitte gib mindestens einen Namen ein.');
    return res.redirect(`/mitgliederbereich/events/${e.id}`);
  }
  const checkInNow = req.body.checkin === '1';
  const insert = db.prepare(
    `INSERT INTO guests (event_id, name, email, checked_in_at, checked_in_by)
     VALUES (?, ?, ?, ${checkInNow ? "datetime('now')" : 'NULL'}, ?)`
  );
  tx(() => {
    for (const g of guests) insert.run(e.id, g.name, g.email, checkInNow ? req.user.id : null);
  });
  flash(req, 'success', guests.length === 1 ? `${guests[0].name} hinzugefügt.` : `${guests.length} Gäste hinzugefügt.`);
  res.redirect(`/mitgliederbereich/events/${e.id}`);
});

function loadGuest(req, res, e) {
  const g = db.prepare('SELECT * FROM guests WHERE id = ? AND event_id = ?').get(Number(req.params.gid), e.id);
  if (!g) res.status(404).render('error', { title: 'Nicht gefunden', message: 'Gast nicht gefunden.' });
  return g;
}

router.post('/:id/gaeste/:gid/checkin', (req, res) => {
  const e = loadEvent(req, res);
  if (!e) return;
  const g = loadGuest(req, res, e);
  if (!g) return;
  const present = req.body.present === '1';
  db.prepare(
    `UPDATE guests SET checked_in_at = ${present ? "datetime('now')" : 'NULL'}, checked_in_by = ? WHERE id = ?`
  ).run(present ? req.user.id : null, g.id);

  if (req.get('Accept') === 'application/json') {
    const n = db.prepare('SELECT COUNT(*) AS n FROM guests WHERE event_id = ? AND checked_in_at IS NOT NULL').get(e.id).n;
    const row = db.prepare('SELECT checked_in_at FROM guests WHERE id = ?').get(g.id);
    return res.json({
      ok: true, on: present,
      meta: present ? `${fmtDateTime(row.checked_in_at)} · ${req.user.display_name}` : '',
      counters: { 'present-count': n, 'present-meter': n },
    });
  }
  res.redirect(`/mitgliederbereich/events/${e.id}#gast-${g.id}`);
});

// Teilnahmebeitrag bezahlt (z.B. bar am Eingang). Darf jedes Vorstandsmitglied erfassen.
router.post('/:id/gaeste/:gid/bezahlt', (req, res) => {
  const e = loadEvent(req, res);
  if (!e) return;
  const g = loadGuest(req, res, e);
  if (!g) return;
  const paid = req.body.present === '1';
  if (paid && !e.fee_cents) {
    flash(req, 'error', 'Für dieses Event ist kein Teilnahmebeitrag festgelegt. Trage ihn unter «Bearbeiten» ein.');
    return res.redirect(`/mitgliederbereich/events/${e.id}`);
  }
  tx(() => {
    db.prepare(
      `UPDATE guests SET paid_at = ${paid ? "datetime('now')" : 'NULL'}, paid_cents = ? WHERE id = ?`
    ).run(paid ? e.fee_cents : null, g.id);
    syncEventFees(e.id);
  });
  if (req.get('Accept') === 'application/json') {
    const s = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(paid_cents), 0) AS sum FROM guests WHERE event_id = ? AND paid_at IS NOT NULL').get(e.id);
    return res.json({
      ok: true, on: paid, meta: paid ? `bezahlt ${fmtCHF(e.fee_cents)}` : '',
      counters: { 'paid-count': s.n, 'paid-sum': fmtCHF(s.sum) },
    });
  }
  res.redirect(`/mitgliederbereich/events/${e.id}#gast-${g.id}`);
});

router.post('/:id/gaeste/:gid/loeschen', (req, res) => {
  const e = loadEvent(req, res);
  if (!e) return;
  const g = loadGuest(req, res, e);
  if (!g) return;
  tx(() => {
    db.prepare('DELETE FROM guests WHERE id = ?').run(g.id);
    if (g.paid_at) syncEventFees(e.id);
  });
  flash(req, 'success', `${g.name} von der Gästeliste entfernt.`);
  res.redirect(`/mitgliederbereich/events/${e.id}`);
});

// Teilnehmerliste für die Schule: nur Personen, die bei der Anmeldung informiert wurden und nicht
// widersprochen haben (Art. 34 Abs. 4 der Statuten). Enthält bewusst nur die Namen.
router.get('/:id/schulliste.csv', (req, res) => {
  const e = loadManaged(req, res);
  if (!e) return;
  if (!e.share_with_school) return res.redirect(`/mitgliederbereich/events/${e.id}`);
  const names = db.prepare('SELECT name FROM guests WHERE event_id = ? AND school_ok = 1 ORDER BY name COLLATE NOCASE').all(e.id);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="teilnehmende-schule-${e.id}.csv"`);
  res.send(toCsv(['Name'], names.map((g) => [g.name])));
});

router.get('/:id/anwesenheit.csv', (req, res) => {
  const e = loadEvent(req, res);
  if (!e) return;
  const guests = db
    .prepare(
      `SELECT g.*, u.display_name AS checker FROM guests g LEFT JOIN users u ON u.id = g.checked_in_by
       WHERE g.event_id = ? ORDER BY g.name COLLATE NOCASE`
    )
    .all(e.id);
  const questions = Q.questionsFor(e.id);
  const answers = Q.answersFor(e.id);
  const memberOf = guestMembers(guests);
  const csv = toCsv(
    ['Name', 'E-Mail', 'Anwesend', 'Eingecheckt um', 'Eingecheckt von', 'Verbindlich angemeldet am', 'Zugesagt CHF', 'Bezahlt CHF', 'Mitglied', ...questions.map((q) => q.label)],
    guests.map((g) => [g.name, g.email || '', g.checked_in_at ? 'ja' : 'nein', fmtDateTime(g.checked_in_at), g.checker || '',
      fmtDateTime(g.committed_at), g.committed_at ? centsToInput(g.committed_cents) : '',
      g.paid_at ? centsToInput(g.paid_cents) : '',
      { login: 'ja (mit Login)', name: 'Name stimmt überein', denied: 'nein, laut Mitglied falsch' }[memberOf.get(g.id)] || '', ...questions.map((q) => (answers.get(g.id) || {})[q.id] || '')])
  );
  const slug = e.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'event';
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="anwesenheit-${slug}-${fmtDate(e.date).replace(/\./g, '-')}.csv"`);
  res.send(csv);
});

module.exports = router;
