'use strict';
// Wahlen und Abstimmungen nach den Statuten (Art. 14, 15 und 17)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { db } = require('./helpers');
const E = require('../src/elections');
const { today } = require('../src/helpers');

const LONG_AGO = '2020-01-01';
let n = 0;
function addMember({ type = 'ordentlich', joined = LONG_AGO, active = 1 } = {}) {
  n++;
  const mid = db.prepare('INSERT INTO members (name, first_name, last_name, member_type, joined_at, active) VALUES (?, ?, ?, ?, ?, ?)')
    .run(`Test Person${n}`, 'Test', `Person${n}`, type, joined, active).lastInsertRowid;
  return db.prepare('SELECT * FROM members WHERE id = ?').get(mid);
}
const voters = Array.from({ length: 9 }, () => addMember());

function addVote(fields) {
  const v = { kind: 'sach', mode: 'versammlung', title: 'Test', ...fields };
  const cols = Object.keys(v);
  return E.getVote(db.prepare(`INSERT INTO member_votes (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...Object.values(v)).lastInsertRowid);
}
const close = (v) => { db.prepare("UPDATE member_votes SET status = 'geschlossen' WHERE id = ?").run(v.id); return E.resultOf(E.getVote(v.id)); };

/** Sachabstimmung mit so vielen Ja, Nein und Enthaltungen durchführen */
function ballot(majority, yes, no, abstain = 0) {
  const v = addVote({ majority });
  assert.equal(E.openVote(v, null), null);
  const choices = [...Array(yes).fill('ja'), ...Array(no).fill('nein'), ...Array(abstain).fill('enthaltung')];
  choices.forEach((c, i) => assert.ok(E.castVote(v, voters[i], c)));
  return close(v).outcome;
}

/** Wahl mit Stimmen pro Kandidatur, z.B. [[0], [0, 1], []] */
function election(lists, { seats = 1, round = 1, mode = 'versammlung' } = {}) {
  const v = addVote({ kind: 'wahl', office: 'vorstand', seats, round, mode });
  const ids = [0, 1, 2].map((i) => db.prepare('INSERT INTO vote_candidates (vote_id, member_id, name) VALUES (?, ?, ?)').run(v.id, voters[i].id, `Kandidatur ${i}`).lastInsertRowid);
  db.prepare("UPDATE member_votes SET status = 'offen' WHERE id = ?").run(v.id);
  voters.forEach((m) => db.prepare('INSERT INTO vote_voters (vote_id, member_id) VALUES (?, ?)').run(v.id, m.id));
  lists.forEach((l, i) => E.castVote(v, voters[i], JSON.stringify(l.map((k) => Number(ids[k])))));
  const r = close(v);
  return { ...r, elected: r.rows.filter((x) => x.elected).map((x) => x.name.at(-1)).sort().join('') };
}

test('stimmberechtigt ist, wer aktiv ist, die richtige Kategorie hat und 30 Tage dabei ist', () => {
  const yes = [addMember({ type: 'ausserordentlich' }), addMember({ joined: E.addDays(today(), -30) })];
  const no = [addMember({ type: 'assoziiert' }), addMember({ joined: E.addDays(today(), -29) }), addMember({ active: 0 })];
  const ids = new Set(E.eligibleMembers().map((m) => m.id));
  yes.forEach((m) => assert.ok(ids.has(m.id), m.name));
  no.forEach((m) => assert.ok(!ids.has(m.id), m.name));
  // Für die nächsten Tests zählen nur die neun Stimmberechtigten
  yes.forEach((m) => db.prepare('DELETE FROM members WHERE id = ?').run(m.id));
});

test('einfaches Mehr: Enthaltungen zählen nicht', () => {
  assert.equal(ballot('einfach', 2, 1, 5), 'angenommen');
  assert.equal(ballot('einfach', 1, 2), 'abgelehnt');
  assert.equal(ballot('einfach', 2, 2), 'gleich');
  assert.equal(ballot('einfach', 0, 0, 3), 'keine');
});

test('Statutenänderung: zwei Drittel Ja und ein Drittel Beteiligung', () => {
  assert.equal(ballot('statuten', 4, 2), 'angenommen');
  assert.equal(ballot('statuten', 4, 3), 'abgelehnt');
  assert.equal(ballot('statuten', 3, 0), 'angenommen');
  assert.equal(ballot('statuten', 2, 0), 'quorum');
});

test('jedes Mitglied stimmt nur einmal ab, und die Stimme ist nicht mit dem Namen verbunden', () => {
  const v = addVote({});
  E.openVote(v, null);
  assert.equal(E.castVote(v, voters[0], 'ja'), true);
  assert.equal(E.castVote(v, voters[0], 'nein'), false);
  const ballots = db.prepare('SELECT * FROM vote_ballots WHERE vote_id = ?').all(v.id);
  assert.equal(ballots.length, 1);
  assert.deepEqual(Object.keys(ballots[0]).sort(), ['choice', 'id', 'vote_id']);
});

test('Zwischenstände gibt es nicht', () => {
  const v = addVote({});
  E.openVote(v, null);
  assert.equal(E.resultOf(E.getVote(v.id)), null);
});

test('Wahl an der Versammlung: erster Wahlgang mit absolutem Mehr, zweiter mit den meisten Stimmen', () => {
  const votes = [[0], [0], [1], [2]];
  assert.equal(election(votes).elected, '');
  assert.equal(election(votes, { round: 2 }).elected, '0');
  assert.equal(election([[0], [0], [1], []]).elected, '0', 'leere Stimmen zählen nicht zum Mehr');
});

test('bei Stimmengleichheit um den letzten Sitz ist niemand davon gewählt', () => {
  const r = election([[0, 1], [0, 2]], { seats: 2, round: 2 });
  assert.equal(r.elected, '0');
  assert.equal(r.tie, true);
  assert.equal(r.open, 1);
});

test('Fristen der Urabstimmung: 10 Tage, bei Statutenänderungen 14', () => {
  const inDays = (d) => E.addDays(today(), d);
  assert.match(E.openVote(addVote({ mode: 'ura' }), inDays(9)), /mindestens 10 Tage/);
  assert.equal(E.openVote(addVote({ mode: 'ura' }), inDays(10)), null);
  assert.match(E.openVote(addVote({ mode: 'ura', majority: 'statuten' }), inDays(13)), /mindestens 14 Tage/);
  const wahl = addVote({ kind: 'wahl', office: 'praesidium', mode: 'ura' });
  assert.match(E.startCandidacies(wahl, inDays(9)), /mindestens 10 Tage/);
  assert.equal(E.startCandidacies(wahl, inDays(10)), null);
  assert.match(E.openVote(E.getVote(wahl.id), inDays(30)), /Frist abgelaufen/);
});

test('fürs Präsidium kandidieren nur ordentliche Mitglieder', () => {
  const v = { kind: 'wahl', state: 'kandidatur', office: 'praesidium' };
  assert.equal(E.mayCandidate(v, addMember()), true);
  assert.equal(E.mayCandidate(v, addMember({ type: 'ausserordentlich' })), false);
  assert.equal(E.mayCandidate({ ...v, office: 'vorstand' }, addMember({ type: 'ausserordentlich' })), true);
  assert.equal(E.mayCandidate({ ...v, office: 'vorstand' }, addMember({ type: 'assoziiert' })), false);
});
