'use strict';
/*
 * Wahlen und Abstimmungen der Vereinsmitglieder (Statuten Art. 14, 15 und 17).
 *
 * Geheimhaltung: vote_voters hält nur fest, WER schon abgestimmt hat (ohne Zeitpunkt). vote_ballots enthält die
 * Stimmen ohne Namen, mit zufälliger Nummer und ohne Reihenfolge (WITHOUT ROWID). Beides lässt sich nicht verbinden.
 * Zwischenstände werden niemandem gezeigt, auch dem Admin nicht.
 */
const crypto = require('node:crypto');
const { db, tx } = require('./db');
const { today, isIsoDate, str } = require('./helpers');

const OFFICES = { praesidium: 'Präsidium', vizepraesidium: 'Vizepräsidium', quaestorat: 'Quästorat', vorstand: 'Weitere Vorstandsmitglieder', rechnungspruefung: 'Rechnungsprüfungsstelle' };
const MODES = { ura: 'Urabstimmung (online, über mehrere Tage)', versammlung: 'An der Vereinsversammlung' };
const VOTER_TYPES = ['ordentlich', 'ausserordentlich']; // Art. 14 Abs. 3
const MEMBER_DAYS = 30; // Mitgliedschaft mindestens 30 Tage vorher (Art. 14 Abs. 3, Art. 15 Abs. 8)
const MIN_CANDIDATE_DAYS = 10; // Art. 15 Abs. 7
const minVoteDays = (v) => (v.kind === 'sach' && v.majority === 'statuten' ? 14 : 10); // Art. 15 Abs. 4 und 6

function addDays(iso, n) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Tatsächlicher Stand: Fristen laufen von selbst ab. */
function stateOf(v) {
  if (v.status === 'offen' && v.ends_on && today() > v.ends_on) return 'geschlossen';
  if (v.status === 'kandidatur' && today() > v.cand_until) return 'bereit';
  return v.status;
}
const withState = (v) => (v ? { ...v, state: stateOf(v) } : null);
const getVote = (id) => withState(db.prepare('SELECT * FROM member_votes WHERE id = ?').get(id));
const allVotes = () => db.prepare('SELECT * FROM member_votes ORDER BY created_at DESC, id DESC').all().map(withState);
const candidatesOf = (id) => db.prepare('SELECT * FROM vote_candidates WHERE vote_id = ? ORDER BY name COLLATE NOCASE').all(id);

const memberOf = (user) => db.prepare('SELECT m.* FROM members m JOIN users u ON u.member_id = m.id WHERE u.id = ?').get(user.id) || null;
const canVoteType = (m) => !!m && !!m.active && VOTER_TYPES.includes(m.member_type);

/** Wer wäre heute stimmberechtigt? */
function eligibleMembers() {
  return db.prepare("SELECT * FROM members WHERE active = 1 AND member_type IN ('ordentlich', 'ausserordentlich') AND joined_at <= ?")
    .all(addDays(today(), -MEMBER_DAYS));
}

/** Zahlen für die Vorbereitung: Stimmberechtigte, davon ohne Login bzw. ohne E-Mail. */
function readiness() {
  const list = eligibleMembers();
  const logins = new Set(db.prepare('SELECT member_id FROM users WHERE active = 1 AND member_id IS NOT NULL').all().map((u) => u.member_id));
  return {
    count: list.length,
    noLogin: list.filter((m) => !logins.has(m.id)).map((m) => m.name),
    noEmail: list.filter((m) => !m.email).length,
    noDate: db.prepare("SELECT COUNT(*) AS n FROM members WHERE active = 1 AND member_type IN ('ordentlich', 'ausserordentlich') AND joined_at IS NULL").get().n,
  };
}

function readVote(body) {
  const kind = body.kind === 'sach' ? 'sach' : 'wahl';
  const office = kind === 'wahl' && Object.hasOwn(OFFICES, String(body.office)) ? String(body.office) : null;
  const multi = office === 'vorstand' || office === 'rechnungspruefung';
  const v = {
    kind, office,
    mode: body.mode === 'versammlung' ? 'versammlung' : 'ura',
    title: str(body.title, 200) || (office ? `Wahl ${OFFICES[office]}` : ''),
    body: str(body.body, 8000),
    seats: multi ? Math.min(7, Math.max(1, Math.floor(Number(body.seats)) || 1)) : 1,
    majority: kind === 'sach' && body.majority === 'statuten' ? 'statuten' : 'einfach',
    round: body.mode === 'versammlung' && body.round === '2' ? 2 : 1,
  };
  const error = kind === 'wahl' && !office ? 'Bitte wähle das Amt.'
    : !v.title ? 'Bitte gib einen Titel ein.'
      : kind === 'sach' && !v.body ? 'Bitte schreib den Antrag mit einer Begründung (Art. 15 der Statuten).' : null;
  return { v, error };
}

/** Kandidaturen ausschreiben (nur Wahlen). Liefert eine Fehlermeldung oder null. */
function startCandidacies(v, until) {
  if (v.kind !== 'wahl' || v.state !== 'entwurf') return 'Das ist hier nicht möglich.';
  const min = addDays(today(), v.mode === 'ura' ? MIN_CANDIDATE_DAYS : 0);
  if (!isIsoDate(until) || until < min) return `Die Frist für Kandidaturen muss mindestens ${MIN_CANDIDATE_DAYS} Tage dauern (Art. 15 Abs. 7 der Statuten).`;
  db.prepare("UPDATE member_votes SET status = 'kandidatur', cand_until = ? WHERE id = ?").run(until, v.id);
  return null;
}

/** Abstimmung eröffnen: hält fest, wer stimmberechtigt ist. Danach ist nichts mehr änderbar. */
function openVote(v, endsOn) {
  if (v.kind === 'wahl') {
    if (v.mode === 'ura' && v.state !== 'bereit') return 'Zuerst müssen die Kandidaturen ausgeschrieben und die Frist abgelaufen sein (Art. 15 Abs. 7 der Statuten).';
    if (!['entwurf', 'kandidatur', 'bereit'].includes(v.state)) return 'Diese Wahl ist schon eröffnet.';
    if (!candidatesOf(v.id).length) return 'Es gibt noch keine Kandidaturen.';
  } else if (v.state !== 'entwurf') return 'Diese Abstimmung ist schon eröffnet.';
  if (v.mode === 'ura' && (!isIsoDate(endsOn) || endsOn < addDays(today(), minVoteDays(v)))) {
    return `Die Abstimmung muss mindestens ${minVoteDays(v)} Tage dauern (Art. 15 der Statuten).`;
  }
  const voters = eligibleMembers();
  if (!voters.length) return 'Es gibt keine stimmberechtigten Mitglieder.';
  tx(() => {
    const ins = db.prepare('INSERT INTO vote_voters (vote_id, member_id, voted) VALUES (?, ?, 0)');
    voters.forEach((m) => ins.run(v.id, m.id));
    db.prepare("UPDATE member_votes SET status = 'offen', opened_at = datetime('now'), ends_on = ? WHERE id = ?").run(v.mode === 'ura' ? endsOn : null, v.id);
  });
  return null;
}

/** Darf diese Person jetzt abstimmen? -> 'ja' | 'schon' | 'nicht' */
function voterStatus(v, member) {
  if (!member) return 'nicht';
  const row = db.prepare('SELECT voted FROM vote_voters WHERE vote_id = ? AND member_id = ?').get(v.id, member.id);
  return !row ? 'nicht' : row.voted ? 'schon' : 'ja';
}

/** Stimme lesen: Sachfrage 'ja'/'nein'/'enthaltung', Wahl als sortierte Liste von Kandidaturen ([] = leer). */
function readChoice(v, body) {
  if (v.kind === 'sach') return ['ja', 'nein', 'enthaltung'].includes(body.choice) ? { choice: body.choice } : { error: 'Bitte wähle Ja, Nein oder Enthaltung.' };
  const raw = [].concat(body.choice || []);
  if (!raw.length) return { error: 'Bitte wähle eine Person oder «leer».' };
  const valid = new Set(candidatesOf(v.id).map((c) => c.id));
  const ids = [...new Set(raw.filter((x) => x !== 'leer').map(Number))];
  if (raw.includes('leer') && ids.length) return { error: '«Leer» und eine Person zusammen geht nicht.' };
  if (ids.some((i) => !valid.has(i))) return { error: 'Diese Kandidatur gibt es nicht.' };
  if (ids.length > v.seats) return { error: `Du kannst höchstens ${v.seats} Personen wählen.` };
  return { choice: JSON.stringify(ids.sort((a, b) => a - b)) };
}

/** Gibt die Stimme ab. Beides zusammen oder gar nicht; ein zweites Mal ist unmöglich. */
function castVote(v, member, choice) {
  return tx(() => {
    const r = db.prepare('UPDATE vote_voters SET voted = 1 WHERE vote_id = ? AND member_id = ? AND voted = 0').run(v.id, member.id);
    if (Number(r.changes) !== 1) return false;
    db.prepare('INSERT INTO vote_ballots (id, vote_id, choice) VALUES (?, ?, ?)').run(crypto.randomBytes(16).toString('hex'), v.id, choice);
    return true;
  });
}

function turnout(id) {
  const r = db.prepare('SELECT COUNT(*) AS eligible, COALESCE(SUM(voted), 0) AS voted FROM vote_voters WHERE vote_id = ?').get(id);
  return { ...r, percent: r.eligible ? Math.round((r.voted / r.eligible) * 100) : 0 };
}

/** Ergebnis – erst nach dem Schluss. */
function resultOf(v) {
  if (v.state !== 'geschlossen') return null;
  const part = turnout(v.id);
  const ballots = db.prepare('SELECT choice FROM vote_ballots WHERE vote_id = ?').all(v.id).map((b) => b.choice);
  if (v.kind === 'sach') {
    const n = (c) => ballots.filter((b) => b === c).length;
    const [yes, no, abstain] = [n('ja'), n('nein'), n('enthaltung')];
    const valid = yes + no;
    const quorum = v.majority !== 'statuten' || part.voted * 3 >= part.eligible; // ein Drittel (Art. 15 Abs. 5)
    const majority = v.majority === 'statuten' ? valid > 0 && yes * 3 >= valid * 2 : yes > no;
    const outcome = !valid ? 'keine' : !quorum ? 'quorum' : majority ? 'angenommen' : yes === no && v.majority === 'einfach' ? 'gleich' : 'abgelehnt';
    return { ...part, yes, no, abstain, outcome };
  }
  const lists = ballots.map((b) => JSON.parse(b));
  const filled = lists.filter((l) => l.length).length;
  const rows = candidatesOf(v.id).map((c) => ({ ...c, votes: lists.filter((l) => l.includes(c.id)).length })).sort((a, b) => b.votes - a.votes);
  // Versammlung, erster Wahlgang: absolutes Mehr; sonst am meisten Stimmen (Art. 14 Abs. 7, Art. 15 Abs. 7)
  const needed = v.mode === 'versammlung' && v.round === 1 ? Math.floor(filled / 2) + 1 : 1;
  const able = rows.filter((r) => r.votes >= needed);
  const cut = able.length > v.seats ? able[v.seats - 1].votes : 0;
  const tie = able.length > v.seats && able[v.seats].votes === cut;
  rows.forEach((r) => {
    r.tied = tie && r.votes === cut;
    r.elected = able.includes(r) && !r.tied && (able.length <= v.seats || r.votes >= cut);
  });
  return { ...part, rows, empty: lists.length - filled, tie, absolute: needed > 1 || (v.mode === 'versammlung' && v.round === 1) ? needed : null, open: v.seats - rows.filter((r) => r.elected).length };
}

/** Darf dieses Mitglied kandidieren? (Art. 17 Abs. 1; Volljährigkeit und Unabhängigkeit bestätigt die Person selbst) */
function mayCandidate(v, member) {
  if (v.kind !== 'wahl' || v.state !== 'kandidatur' || !member || !member.active) return false;
  if (v.office === 'rechnungspruefung') return true;
  return ['praesidium', 'vizepraesidium'].includes(v.office) ? member.member_type === 'ordentlich' : canVoteType(member);
}

/** Offene Abstimmungen, bei denen die Stimme dieser Person noch fehlt. */
function missingVotes(user) {
  if (!user) return 0;
  return db.prepare(
    `SELECT COUNT(*) AS n FROM vote_voters w JOIN users u ON u.member_id = w.member_id JOIN member_votes v ON v.id = w.vote_id
     WHERE u.id = ? AND w.voted = 0 AND v.status = 'offen' AND (v.ends_on IS NULL OR v.ends_on >= ?)`
  ).get(user.id, today()).n;
}

module.exports = {
  OFFICES, MODES, MIN_CANDIDATE_DAYS, minVoteDays, addDays, getVote, allVotes, candidatesOf, memberOf, canVoteType, eligibleMembers, readiness,
  readVote, startCandidacies, openVote, voterStatus, readChoice, castVote, turnout, resultOf, mayCandidate, missingVotes,
};
