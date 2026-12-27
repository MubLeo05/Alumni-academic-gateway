'use strict';
// Wahlen und Abstimmungen der Vereinsmitglieder. Vorbereiten: Präsidium und Admin. Abstimmen: stimmberechtigte Mitglieder.
const express = require('express');
const { db } = require('../db');
const { forbidden } = require('../middleware');
const { canManageAllPolls: canManage } = require('../permissions');
const { flash, str, today } = require('../helpers');
const E = require('../elections');
const { isTestPhase } = require('../testphase');

const router = express.Router();

const mayDeleteAny = (req) => req.user.role === 'admin' && isTestPhase();
const isBoard = (u) => u.account_type === 'vorstand';

function load(req, res) {
  const v = E.getVote(Number(req.params.id));
  // Entwürfe sieht nur der Vorstand
  if (!v || (v.state === 'entwurf' && !isBoard(req.user))) {
    res.status(404).render('error', { title: 'Nicht gefunden', message: 'Diese Abstimmung gibt es nicht.' });
    return null;
  }
  return v;
}
function loadManaged(req, res) {
  if (!canManage(req.user)) { forbidden(res); return null; }
  return load(req, res);
}
/**
 * Stimme und Kandidatur sind höchstpersönlich – nicht in der «Ansicht als …».
 * Ausnahme: In der Testphase darf der Admin als andere Person kandidieren (zum Ausprobieren), aber nie abstimmen.
 */
function personal(req, res, v, { testOk = false } = {}) {
  if (!req.impersonator) return true;
  if (testOk && isTestPhase()) return true;
  flash(req, 'error', testOk
    ? 'In der «Ansicht als …» kannst du nicht für andere kandidieren.'
    : 'In der «Ansicht als …» kannst du nicht für andere abstimmen.');
  res.redirect(`/mitgliederbereich/wahlen/${v.id}`);
  return false;
}
const back = (res, v) => res.redirect(`/mitgliederbereich/wahlen/${v.id}`);

router.get('/', (req, res) => {
  const me = E.memberOf(req.user);
  const list = E.allVotes().filter((v) => v.state !== 'entwurf' || isBoard(req.user)).map((v) => ({ ...v, mine: E.voterStatus(v, me) }));
  res.render('elections/index', {
    title: 'Wahlen & Abstimmungen', canManage: canManage(req.user), me, mayVote: E.canVoteType(me),
    current: list.filter((v) => !['geschlossen', 'abgebrochen'].includes(v.state)), past: list.filter((v) => ['geschlossen', 'abgebrochen'].includes(v.state)),
  });
});

router.get('/neu', (req, res) => {
  if (!canManage(req.user)) return forbidden(res);
  res.render('elections/form', { title: 'Neue Wahl oder Abstimmung', v: { kind: 'wahl', mode: 'ura', seats: 1, majority: 'einfach', round: 1 }, isNew: true, OFFICES: E.OFFICES, MODES: E.MODES });
});

const FIELDS = ['kind', 'office', 'mode', 'title', 'body', 'seats', 'majority', 'round'];
function save(req, res, existing) {
  const { v, error } = E.readVote(req.body);
  if (error) {
    res.locals.flash = [{ type: 'error', message: error }];
    return res.status(400).render('elections/form', { title: existing ? 'Bearbeiten' : 'Neue Wahl oder Abstimmung', v: { ...existing, ...v }, isNew: !existing, OFFICES: E.OFFICES, MODES: E.MODES });
  }
  const values = FIELDS.map((k) => v[k]);
  let id = existing && existing.id;
  if (existing) db.prepare(`UPDATE member_votes SET ${FIELDS.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...values, id);
  else id = db.prepare(`INSERT INTO member_votes (${FIELDS.join(', ')}, status, created_by) VALUES (${FIELDS.map(() => '?').join(', ')}, 'entwurf', ?)`).run(...values, req.user.id).lastInsertRowid;
  flash(req, 'success', 'Entwurf gespeichert. Die Mitglieder sehen ihn noch nicht.');
  return res.redirect(`/mitgliederbereich/wahlen/${id}`);
}
router.post('/neu', (req, res) => (canManage(req.user) ? save(req, res, null) : forbidden(res)));

router.get('/:id/bearbeiten', (req, res) => {
  const v = loadManaged(req, res);
  if (!v) return;
  if (v.state !== 'entwurf') return back(res, v);
  res.render('elections/form', { title: 'Bearbeiten', v, isNew: false, OFFICES: E.OFFICES, MODES: E.MODES });
});
router.post('/:id/bearbeiten', (req, res) => {
  const v = loadManaged(req, res);
  if (!v) return;
  if (v.state !== 'entwurf') { flash(req, 'error', 'Nach der Ausschreibung kann nichts mehr geändert werden.'); return back(res, v); }
  save(req, res, v);
});

router.get('/:id', (req, res) => {
  const v = load(req, res);
  if (!v) return;
  const me = E.memberOf(req.user);
  const candidates = E.candidatesOf(v.id);
  const manage = canManage(req.user);
  res.render('elections/show', {
    title: v.title, v, me, candidates, OFFICES: E.OFFICES, MODES: E.MODES, canManage: manage, canDeleteAny: mayDeleteAny(req),
    mine: E.voterStatus(v, me), turnout: E.turnout(v.id), result: E.resultOf(v),
    mayCandidate: E.mayCandidate(v, me), myCandidacy: me ? candidates.find((c) => c.member_id === me.id) || null : null,
    ready: manage && ['entwurf', 'kandidatur', 'bereit'].includes(v.state) ? E.readiness() : null,
    members: manage && v.kind === 'wahl' && ['entwurf', 'kandidatur', 'bereit'].includes(v.state)
      ? db.prepare('SELECT id, name, member_type FROM members WHERE active = 1 ORDER BY last_name COLLATE NOCASE, first_name').all()
        .filter((m) => E.mayCandidate({ ...v, state: 'kandidatur' }, { ...m, active: 1 }) && !candidates.some((c) => c.member_id === m.id)) : [],
    minCand: E.addDays(today(), E.MIN_CANDIDATE_DAYS), minEnd: E.addDays(today(), E.minVoteDays(v)), minDays: E.minVoteDays(v),
  });
});

// ---------- Kandidaturen ----------
router.post('/:id/ausschreiben', (req, res) => {
  const v = loadManaged(req, res);
  if (!v) return;
  const error = E.startCandidacies(v, str(req.body.until, 10));
  flash(req, error ? 'error' : 'success', error || 'Ausgeschrieben. Mitglieder können jetzt kandidieren.');
  back(res, v);
});

router.post('/:id/kandidatur', (req, res) => {
  const v = load(req, res);
  if (!v || !personal(req, res, v, { testOk: true })) return;
  const me = E.memberOf(req.user);
  let error = null;
  if (!E.mayCandidate(v, me)) error = 'Du kannst für dieses Amt nicht kandidieren, oder die Frist ist abgelaufen.';
  else if (E.candidatesOf(v.id).some((c) => c.member_id === me.id)) error = 'Du kandidierst schon.';
  else if (req.body.confirm !== '1') error = 'Bitte bestätige, dass du die Voraussetzungen erfüllst.';
  if (!error) db.prepare('INSERT INTO vote_candidates (vote_id, member_id, name, statement) VALUES (?, ?, ?, ?)').run(v.id, me.id, me.name, str(req.body.statement, 3000) || null);
  flash(req, error ? 'error' : 'success', error || 'Deine Kandidatur ist eingetragen. Viel Erfolg!');
  back(res, v);
});

router.post('/:id/kandidatur-zurueck', (req, res) => {
  const v = load(req, res);
  if (!v || !personal(req, res, v, { testOk: true })) return;
  const me = E.memberOf(req.user);
  if (me && ['kandidatur', 'bereit'].includes(v.state)) {
    db.prepare('DELETE FROM vote_candidates WHERE vote_id = ? AND member_id = ?').run(v.id, me.id);
    flash(req, 'success', 'Deine Kandidatur ist zurückgezogen.');
  }
  back(res, v);
});

// Kandidaturen, die auf anderem Weg eingegangen sind (z.B. per E-Mail), trägt das Präsidium ein
router.post('/:id/kandidaturen', (req, res) => {
  const v = loadManaged(req, res);
  if (!v) return;
  const m = db.prepare('SELECT * FROM members WHERE id = ? AND active = 1').get(Number(req.body.member_id));
  const ok = v.kind === 'wahl' && ['entwurf', 'kandidatur', 'bereit'].includes(v.state) && E.mayCandidate({ ...v, state: 'kandidatur' }, m);
  if (!ok) flash(req, 'error', 'Diese Person kann für dieses Amt nicht eingetragen werden.');
  else if (E.candidatesOf(v.id).some((c) => c.member_id === m.id)) flash(req, 'error', `${m.name} kandidiert schon.`);
  else {
    db.prepare('INSERT INTO vote_candidates (vote_id, member_id, name, statement) VALUES (?, ?, ?, ?)').run(v.id, m.id, m.name, str(req.body.statement, 3000) || null);
    flash(req, 'success', `${m.name} eingetragen.`);
  }
  back(res, v);
});
router.post('/:id/kandidaturen/:cid/entfernen', (req, res) => {
  const v = loadManaged(req, res);
  if (!v) return;
  if (['entwurf', 'kandidatur', 'bereit'].includes(v.state)) {
    db.prepare('DELETE FROM vote_candidates WHERE id = ? AND vote_id = ?').run(Number(req.params.cid), v.id);
    flash(req, 'success', 'Kandidatur entfernt.');
  } else flash(req, 'error', 'Die Wahl läuft schon – Kandidaturen können nicht mehr geändert werden.');
  back(res, v);
});

// ---------- Eröffnen, schliessen, abbrechen ----------
router.post('/:id/eroeffnen', (req, res) => {
  const v = loadManaged(req, res);
  if (!v) return;
  const error = E.openVote(v, str(req.body.ends_on, 10));
  flash(req, error ? 'error' : 'success', error || 'Eröffnet. Die stimmberechtigten Mitglieder können jetzt abstimmen.');
  back(res, v);
});
router.post('/:id/schliessen', (req, res) => {
  const v = loadManaged(req, res);
  if (!v) return;
  if (v.state === 'offen' && v.mode === 'versammlung') {
    db.prepare("UPDATE member_votes SET status = 'geschlossen', closed_at = datetime('now') WHERE id = ?").run(v.id);
    flash(req, 'success', 'Geschlossen. Das Ergebnis ist jetzt sichtbar.');
  } else flash(req, 'error', 'Eine Urabstimmung endet erst mit der Frist.');
  back(res, v);
});
router.post('/:id/abbrechen', (req, res) => {
  const v = loadManaged(req, res);
  if (!v) return;
  if (['kandidatur', 'bereit', 'offen'].includes(v.state)) {
    db.prepare("UPDATE member_votes SET status = 'abgebrochen', closed_at = datetime('now') WHERE id = ?").run(v.id);
    db.prepare('DELETE FROM vote_ballots WHERE vote_id = ?').run(v.id); // Zwischenstand bleibt geheim
    flash(req, 'success', 'Abgebrochen. Bereits abgegebene Stimmen wurden gelöscht und nicht ausgezählt.');
  }
  back(res, v);
});
router.post('/:id/loeschen', (req, res) => {
  const v = loadManaged(req, res);
  if (!v) return;
  // In der Testphase darf der Admin alles löschen, danach gibt es nur noch das Löschen von Entwürfen
  if (v.state !== 'entwurf' && !mayDeleteAny(req)) { flash(req, 'error', 'Nur Entwürfe können gelöscht werden.'); return back(res, v); }
  db.prepare('DELETE FROM member_votes WHERE id = ?').run(v.id);
  flash(req, 'success', `«${v.title}» gelöscht.`);
  res.redirect('/mitgliederbereich/wahlen');
});

// ---------- Stimme abgeben ----------
router.post('/:id/stimme', (req, res) => {
  const v = load(req, res);
  if (!v || !personal(req, res, v)) return;
  const me = E.memberOf(req.user);
  const status = E.voterStatus(v, me);
  const { choice, error } = E.readChoice(v, req.body);
  const problem = v.state !== 'offen' ? 'Diese Abstimmung ist nicht offen.' : status === 'nicht' ? 'Du bist bei dieser Abstimmung nicht stimmberechtigt.'
    : status === 'schon' ? 'Du hast schon abgestimmt.' : error;
  const ok = !problem && E.castVote(v, me, choice);
  flash(req, ok ? 'success' : 'error', ok ? 'Danke! Deine Stimme ist geheim gespeichert.' : problem || 'Du hast schon abgestimmt.');
  back(res, v);
});

module.exports = router;
