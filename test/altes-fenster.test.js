'use strict';
// Zwei Personen gleichzeitig, alte Fenster, abgelaufene Anmeldung: Nichts wird still überschrieben, doppelt gemacht oder verloren.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { db, startSite, addUser, addEvent, Visitor, DRAWING } = require('./helpers');
const { parseAmount, nextPath, pollResult } = require('../src/helpers');

const BASE = '/mitgliederbereich';
const FIN = `${BASE}/finanzen`;
const EVENTS = `${BASE}/events`;
const id = {};
const as = {};
let origin;

before(async () => {
  origin = await startSite();
  id.praes = addUser('praes', { position: 'praesidentin' });
  id.vize = addUser('vize', { position: 'vizepraesident' });
  id.quaestor = addUser('quaestor', { position: 'quaestor' });
  id.board = addUser('board', { position: 'mitglieder' });
  id.member = addUser('member', { type: 'mitglied' });
  id.school = addUser('school', { type: 'schule' });
  for (const name of ['praes', 'vize', 'quaestor', 'board', 'member', 'school']) as[name] = await new Visitor(origin).login(name);
  as.admin = new Visitor(origin);
  db.prepare("UPDATE users SET password_hash = (SELECT password_hash FROM users WHERE id = ?) WHERE username = 'test.admin'").run(id.praes);
  await as.admin.login('test.admin');
});

const row = (table, rid) => db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(rid);
const seenIn = (html, name = 'seen') => new RegExp(`name="${name}" value="([^"]*)"`).exec(html)[1];
const receipt = (eventId, cents, by = id.board) => Number(db.prepare(
  `INSERT INTO transactions (kind, amount_cents, date, description, event_id, status, reimburse, paid_by, submitted_by, created_by)
   VALUES ('ausgabe', ?, '2026-01-15', 'Testauslage', ?, 'offen', 1, 'privat', ?, ?)`
).run(cents, eventId, by, by).lastInsertRowid);

test('Beträge über einer Million werden abgelehnt', () => {
  assert.equal(parseAmount('1000000'), 100000000);
  for (const v of ['1000000.01', '99999999999999999', '9'.repeat(30)]) assert.equal(parseAmount(v), null, v);
});

test('eine schon genehmigte Quittung kann niemand nochmals genehmigen und dabei umstellen, wer zurückzahlt', async () => {
  const tid = receipt(null, 5000);
  await as.quaestor.post(`${FIN}/${tid}/pruefen`, { action: 'genehmigen', refund_by: 'verein' });
  await as.praes.post(`${FIN}/${tid}/pruefen`, { action: 'genehmigen', refund_by: 'schule' });
  assert.deepEqual([row('transactions', tid).refund_by, row('transactions', tid).reviewed_by], ['verein', id.quaestor]);
});

test('ändert sich der Betrag während der Prüfung, gilt die Genehmigung nicht', async () => {
  for (const list of [false, true]) {
    const tid = receipt(null, 5000);
    const page = (await as.quaestor.get(list ? `${FIN}/pruefen` : `${FIN}/${tid}`)).text;
    const seen = seenIn(page, list ? `seen_${tid}` : 'seen');
    const send = (value) => (list
      ? as.quaestor.post(`${FIN}/pruefen`, { ids: tid, refund_all: 'verein', [`seen_${tid}`]: value })
      : as.quaestor.post(`${FIN}/${tid}/pruefen`, { action: 'genehmigen', refund_by: 'verein', seen: value }));
    db.prepare('UPDATE transactions SET amount_cents = 50000 WHERE id = ?').run(tid);
    await send(seen);
    assert.equal(row('transactions', tid).status, 'offen');
    await send(seenIn((await as.quaestor.get(list ? `${FIN}/pruefen` : `${FIN}/${tid}`)).text, list ? `seen_${tid}` : 'seen'));
    assert.equal(row('transactions', tid).status, 'genehmigt');
  }
});

test('Ausgaben, die vor dem Budget erfasst wurden, zählen zum Budget', async () => {
  const [a, b] = [addEvent('Budget A'), addEvent('Budget B')];
  const [ta, tb] = [receipt(a, 1000), receipt(b, 2000)];
  const form = (eventId) => ({ scope: 'event', event_id: eventId, title: 'Budget', amount: '100' });
  await as.quaestor.post(`${FIN}/budgets/neu`, form(a));
  const bid = db.prepare('SELECT id FROM budgets WHERE event_id = ?').get(a).id;
  assert.deepEqual([row('transactions', ta).budget_id, row('transactions', tb).budget_id], [bid, null]);
  // Das Budget gehört jetzt zum anderen Event
  await as.quaestor.post(`${FIN}/budgets/${bid}/bearbeiten`, form(b));
  assert.deepEqual([row('transactions', ta).budget_id, row('transactions', tb).budget_id], [null, bid]);
  // Die Ausgabe wechselt das Event: Das alte Budget passt nicht mehr
  await as.quaestor.post(`${FIN}/${tb}/bearbeiten`, {
    kind: 'ausgabe', amount: '20', date: '2026-01-15', description: 'Testauslage', event_id: a, budget_id: bid, paid_by: 'privat', submitted_by: id.board,
  });
  assert.deepEqual([row('transactions', tb).event_id, row('transactions', tb).budget_id], [a, null]);
});

test('Abschliessen geht erst, wenn die Teilnahmebeiträge genehmigt sind', async () => {
  const eid = addEvent('Beiträge offen', '2026-01-15', { fee_cents: 1500 });
  const guest = db.prepare("INSERT INTO guests (event_id, name) VALUES (?, 'Gast')").run(eid).lastInsertRowid;
  await as.board.post(`${EVENTS}/${eid}/gaeste/${guest}/bezahlt`, { present: '1' });
  assert.match((await as.praes.get(`${EVENTS}/${eid}`)).text, /CHF 15\.00 \(Teilnahmebeiträge\) sind noch nicht genehmigt/);
  assert.match((await as.praes.get(`${EVENTS}/${eid}/schlussabrechnung`)).text, /Einnahmen von CHF 15\.00 sind noch nicht genehmigt/);
  await as.praes.post(`${EVENTS}/${eid}/abschliessen`);
  assert.equal(row('events', eid).closed_at, null);
  await as.vize.post(`${FIN}/${db.prepare('SELECT id FROM transactions WHERE event_id = ?').get(eid).id}/pruefen`, { action: 'genehmigen' });
  await as.praes.post(`${EVENTS}/${eid}/abschliessen`);
  assert.ok(row('events', eid).closed_at);
});

test('Freigabe nur für den Stand, den man gesehen hat; überwiesen wird einmal; abgeschlossen heisst nicht löschbar', async () => {
  const eid = addEvent('Freigabe');
  const tid = receipt(eid, 10000);
  await as.quaestor.post(`${FIN}/${tid}/pruefen`, { action: 'genehmigen', refund_by: 'verein' });
  await as.praes.post(`${EVENTS}/${eid}/abschliessen`);
  const release = (who, rolle, seen) => as[who].post(`${EVENTS}/${eid}/freigeben`, { rolle, drawing: DRAWING, seen });
  const old = seenIn((await as.praes.get(`${EVENTS}/${eid}`)).text);
  db.prepare("UPDATE transactions SET description = 'Etwas anderes' WHERE id = ?").run(tid);
  await release('praes', 'praes', old);
  assert.equal(row('events', eid).approved_praes_at, null);
  await release('praes', 'praes', seenIn((await as.praes.get(`${EVENTS}/${eid}`)).text));
  await release('quaestor', 'quaestor', seenIn((await as.quaestor.get(`${EVENTS}/${eid}`)).text));
  assert.ok(row('events', eid).approved_praes_at && row('events', eid).approved_quaestor_at);

  const pay = (who) => as[who].post(`${EVENTS}/${eid}/abrechnung/${id.board}/ueberwiesen`);
  const paid = () => db.prepare('SELECT paid_out_at, paid_out_by FROM event_settlements WHERE event_id = ?').get(eid);
  await pay('quaestor');
  const first = paid();
  assert.equal(first.paid_out_by, id.quaestor);
  await pay('praes');
  assert.deepEqual({ ...paid() }, { ...first });

  await as.praes.post(`${EVENTS}/${eid}/loeschen`);
  assert.ok(row('events', eid), 'ein abgeschlossenes Event bleibt');
});

test('gleichzeitig bearbeitet: Das zweite Speichern überschreibt nicht still, das dritte gilt', async () => {
  const eid = addEvent('Zwei Fenster', '2026-05-01');
  const bid = Number(db.prepare("INSERT INTO budgets (title, scope, semester, amount_cents) VALUES ('Alt', 'semester', 'HS 2026', 10000)").run().lastInsertRowid);
  const mid = Number(db.prepare("INSERT INTO members (name, first_name, last_name, phone, member_type, joined_at) VALUES ('Eva Muster', 'Eva', 'Muster', '+41 79 123 45 67', 'ordentlich', '2026-01-01')").run().lastInsertRowid);
  const tid = receipt(null, 5000);
  const cases = [
    ['events', eid, `${EVENTS}/${eid}/bearbeiten`, 'name', { date: '2026-05-01' }],
    ['budgets', bid, `${FIN}/budgets/${bid}/bearbeiten`, 'title', { scope: 'semester', semester: 'HS 2026', amount: '100' }],
    ['members', mid, `${BASE}/mitglieder/${mid}`, 'first_name', { last_name: 'Muster', phone: '+41 79 123 45 67', member_type: 'ordentlich', active: '1', joined_at: '2026-01-01' }],
    ['transactions', tid, `${FIN}/${tid}/bearbeiten`, 'description', { kind: 'ausgabe', amount: '50', date: '2026-01-15', paid_by: 'privat', submitted_by: id.board }],
  ];
  for (const [table, rid, url, field, rest] of cases) {
    const seen = seenIn((await as.admin.get(url)).text);
    const first = await as.admin.post(url, { ...rest, [field]: 'Erste', seen });
    assert.equal(first.status, 302, `${table}: ${/flash-error[^>]*>([^<]*)/.exec(first.text)?.[1]}`);
    const second = await as.admin.post(url, { ...rest, [field]: 'Zweite', seen });
    assert.equal(second.status, 409, table);
    assert.match(second.text, /«Erste»/);
    assert.match(second.text, /Zweite/);
    assert.equal(row(table, rid)[field], 'Erste');
    await as.admin.post(url, { ...rest, [field]: 'Zweite', seen: seenIn(second.text) });
    assert.equal(row(table, rid)[field], 'Zweite');
  }
});

test('Passwort-Speicher: gleichzeitig bearbeitet, und das getippte Passwort kommt nie zurück', async () => {
  await as.admin.post(`${BASE}/passwoerter/entsperren`, { password: 'nur-fuer-tests' });
  await as.admin.post(`${BASE}/passwoerter/neu`, { service: 'Dienst', secret: 'erstes' });
  const vid = db.prepare('SELECT id FROM vault_entries').get().id;
  const url = `${BASE}/passwoerter/${vid}/bearbeiten`;
  const seen = seenIn((await as.admin.get(url)).text);
  await as.admin.post(url, { service: 'Dienst', secret: 'zweites', seen });
  const saved = row('vault_entries', vid).secret_enc;
  const res = await as.admin.post(url, { service: 'Dienst', secret: 'geheim-drei', seen });
  assert.equal(res.status, 409);
  assert.doesNotMatch(res.text, /geheim-drei/);
  assert.equal(row('vault_entries', vid).secret_enc, saved);
});

test('abgelaufene Anmeldung: klare Meldung und danach zurück zum Formular', async () => {
  const gone = new Visitor(origin);
  const res = await gone.request(`${EVENTS}/neu`, { method: 'POST', body: new URLSearchParams({ name: 'X' }), headers: { Referer: `${origin}${EVENTS}/neu` } });
  assert.deepEqual([res.status, res.location], [302, `${BASE}/login?weiter=${encodeURIComponent(`${EVENTS}/neu`)}`]);
  const page = await gone.get(res.location);
  assert.match(page.text, /Anmeldung ist abgelaufen\. Es wurde nichts gespeichert/);
  assert.equal((await gone.post(`${BASE}/login`, { username: 'board', password: 'nur-fuer-tests', weiter: `${EVENTS}/neu` })).location, `${EVENTS}/neu`);
  const upload = new FormData();
  upload.set('amount', '5');
  assert.equal((await new Visitor(origin).request(`${FIN}/neu`, { method: 'POST', body: upload })).location, `${BASE}/login`);
  assert.equal((await new Visitor(origin).request(`${BASE}/passwoerter/1/anzeigen`, { method: 'POST', body: new URLSearchParams(), headers: { Accept: 'application/json' } })).status, 401);
});

test('Login mit abgelaufenem Formular zeigt nochmals das Login statt eine Fehlerseite', async () => {
  const res = await new Visitor(origin).post(`${BASE}/login`, { _csrf: 'alt', username: 'board', password: 'x' });
  assert.equal(res.status, 403);
  assert.match(res.text, /war zu lange offen[\s\S]*name="username"/);
  assert.equal((await as.board.post(`${BASE}/login`, { _csrf: 'alt', username: 'board', password: 'x' })).location, BASE);
});

test('nach dem Login geht es nur auf Seiten dieser Website weiter', () => {
  for (const ok of ['/anlaesse/3/anmelden', `${EVENTS}/3?a=b`, `${FIN}/neu`]) assert.equal(nextPath(ok), ok);
  for (const bad of ['https://example.com', '//example.com', `${BASE}//example.com`, `${BASE}/login`, `${BASE}/logout`, `${BASE}/ansicht/beenden`, `${BASE}/a\r\nX: 1`, '/kontakt', ['/anlaesse/3/anmelden']]) {
    assert.equal(nextPath(bad), '', String(bad));
  }
});

test('Seiten hinter dem Login bleiben nicht im Browser gespeichert', async () => {
  const res = await fetch(`${origin}${FIN}`, { headers: { Cookie: as.quaestor.cookie } });
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('«Ansicht als …»: keine Stimme für andere, und alte Fenster gelten nach dem Wechsel nicht mehr', async (t) => {
  const phase = (v) => db.prepare("INSERT INTO settings (key, value) VALUES ('test_phase', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(v);
  t.after(() => phase('0'));
  phase('1');
  const pid = Number(db.prepare("INSERT INTO polls (title) VALUES ('Antrag')").run().lastInsertRowid);
  await as.admin.get(`${BASE}/konto`);
  const old = as.admin.csrf;
  await as.admin.post(`${BASE}/admin/benutzer/${id.board}/ansicht`);
  assert.match((await as.admin.get(`${BASE}/abstimmungen/${pid}`)).text, /kannst du nicht abstimmen/);
  await as.admin.post(`${BASE}/abstimmungen/${pid}/stimme`, { choice: 'ja' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM votes WHERE poll_id = ?').get(pid).n, 0);
  assert.equal((await as.admin.post(`${EVENTS}/neu`, { _csrf: old, name: 'Altes Fenster', date: '2026-01-01' })).status, 403);
  await as.admin.get(`${BASE}/konto`);
  await as.admin.post(`${BASE}/ansicht/beenden`);
  await as.admin.get(`${BASE}/konto`);
  await as.admin.post(`${BASE}/abstimmungen/${pid}/stimme`, { choice: 'ja' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM votes WHERE poll_id = ?').get(pid).n, 1);
});

test('Abstimmung: Gleichstand heisst nicht abgelehnt', () => {
  assert.deepEqual([[2, 1], [1, 2], [1, 1], [0, 0]].map(([y, n]) => pollResult(y, n).label), ['Angenommen', 'Abgelehnt', 'Stimmengleichheit', 'Keine gültigen Stimmen']);
});

test('Mitglied: nach dem Löschen und bei den Rückerstattungen führt der Weg auf erlaubte Seiten', async () => {
  const tid = receipt(null, 500, id.member);
  assert.match((await as.member.get(`${FIN}/rueckerstattungen`)).text, /href="\/mitgliederbereich">← Übersicht/);
  assert.equal((await as.member.get(`${FIN}/neu/`)).status, 200);
  assert.equal((await as.member.post(`${FIN}/${tid}/loeschen`)).location, BASE);
  assert.equal((await as.member.get(`${FIN}/`)).status, 403);
});

test('Schule: sieht keinen Knopf zum Anmelden, die Adresse mit Schrägstrich am Schluss geht', async () => {
  const eid = addEvent('Öffentlich', '2099-01-15', { is_public: 1, signup_open: 1, public_text: 'Text' });
  assert.match((await as.board.get('/anlaesse')).text, new RegExp(`/anlaesse/${eid}/anmelden`));
  assert.doesNotMatch((await as.school.get('/anlaesse')).text, /Jetzt anmelden/);
  assert.equal((await as.school.get(`${BASE}/schule/`)).status, 200);
});

test('Nachricht beantworten: Hat inzwischen jemand geantwortet, geht die E-Mail nicht gleich raus', async () => {
  const set = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
  // Kein echter Server: Port 9 auf diesem Computer nimmt keine E-Mails an
  Object.entries({ mail_address: 'verein@example.com', mail_host: '127.0.0.1', mail_port: '9', mail_username: 'x', mail_password_enc: 'x' }).forEach(([k, v]) => set.run(k, v));
  const mid = Number(db.prepare("INSERT INTO messages (name, email, message) VALUES ('Gast', 'gast@example.com', 'Frage')").run().lastInsertRowid);
  const url = `${BASE}/nachrichten/${mid}/antworten`;
  const page = (await as.board.get(url)).text;
  db.prepare("INSERT INTO message_replies (message_id, token, subject, body, status) VALUES (?, 'andere', 'Re', 'Schon beantwortet', 'gesendet')").run(mid);
  const send = (html) => as.board.post(url, { subject: 'Re', body: 'Meine Antwort', token: seenIn(html, 'token'), seen: seenIn(html) });
  const res = await send(page);
  assert.equal(res.status, 409);
  assert.match(res.text, /Schon beantwortet[\s\S]*Meine Antwort/);
  assert.notEqual((await send(res.text)).status, 409); // beim zweiten Mal wird verschickt (hier scheitert erst der Versand)
});
