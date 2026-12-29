'use strict';
// Quittungen und Event-Abrechnung: Wer darf was, und stimmt am Schluss jeder Betrag?
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { db, startSite, addUser, addEvent, Visitor, DRAWING } = require('./helpers');

const FIN = '/mitgliederbereich/finanzen';
const EVENTS = '/mitgliederbereich/events';
const id = {};
const as = {};

before(async () => {
  const origin = await startSite();
  id.praes = addUser('praes', { position: 'praesidentin' });
  id.vize = addUser('vize', { position: 'vizepraesident' });
  id.quaestor = addUser('quaestor', { position: 'quaestor' });
  id.board = addUser('board', { position: 'mitglieder' });
  id.admin = db.prepare("SELECT id FROM users WHERE role = 'admin'").get().id;
  db.prepare('UPDATE users SET password_hash = (SELECT password_hash FROM users WHERE id = ?) WHERE id = ?').run(id.praes, id.admin);
  for (const [key, name] of Object.entries({ praes: 'praes', vize: 'vize', quaestor: 'quaestor', board: 'board', admin: 'test.admin' })) {
    as[key] = await new Visitor(origin).login(name);
  }
});

const getTx = (tid) => db.prepare('SELECT * FROM transactions WHERE id = ?').get(tid);
const getEvent = (eid) => db.prepare('SELECT * FROM events WHERE id = ?').get(eid);

/** Eine offene private Auslage des Vorstandsmitglieds «board». */
function receipt(eventId, cents, { by = id.board, createdBy = by } = {}) {
  return Number(db.prepare(
    `INSERT INTO transactions (kind, amount_cents, date, description, event_id, status, reimburse, paid_by, submitted_by, created_by)
     VALUES ('ausgabe', ?, '2026-01-15', 'Testauslage', ?, 'offen', 1, 'privat', ?, ?)`
  ).run(cents, eventId, by, createdBy).lastInsertRowid);
}

const approve = (who, tid, refundBy = 'verein') => as[who].post(`${FIN}/${tid}/pruefen`, { action: 'genehmigen', refund_by: refundBy });
const release = (who, eid, rolle) => as[who].post(`${EVENTS}/${eid}/freigeben`, { rolle, drawing: DRAWING });
const settlement = (eid) => db.prepare('SELECT * FROM event_settlements WHERE event_id = ?').all(eid);

/** Abgeschlossenes Event mit einer genehmigten Auslage von CHF 100, die der Verein zurückzahlt. */
async function closedEvent(name) {
  const eid = addEvent(name);
  const tid = receipt(eid, 10000);
  await approve('quaestor', tid);
  await as.praes.post(`${EVENTS}/${eid}/abschliessen`);
  assert.ok(getEvent(eid).closed_at, 'Event ist abgeschlossen');
  assert.equal(settlement(eid)[0].amount_cents, 10000);
  return { eid, tid };
}

test('niemand genehmigt die eigene Quittung, auch der Admin nicht', async () => {
  for (const who of ['quaestor', 'praes', 'admin']) {
    const tid = receipt(null, 5000, { by: id[who] });
    await approve(who, tid);
    assert.equal(getTx(tid).status, 'offen', who);
  }
});

test('wer eine Quittung für andere erfasst, genehmigt sie nicht', async () => {
  const tid = receipt(null, 5000, { createdBy: id.quaestor });
  await approve('quaestor', tid);
  assert.equal(getTx(tid).status, 'offen');
  await approve('vize', tid);
  assert.equal(getTx(tid).status, 'genehmigt');
  assert.equal(getTx(tid).reviewed_by, id.vize);
});

test('ein Vorstandsmitglied ohne passendes Amt genehmigt keine Quittungen', async () => {
  const tid = receipt(null, 5000, { by: id.praes });
  assert.equal((await approve('board', tid)).status, 403);
  assert.equal(getTx(tid).status, 'offen');
});

test('beim Genehmigen muss feststehen, wer das Geld zurückzahlt', async () => {
  const tid = receipt(null, 5000);
  await approve('quaestor', tid, '');
  assert.equal(getTx(tid).status, 'offen');
});

test('eine Änderung am Betrag hebt die Genehmigung auf, und wer geändert hat, genehmigt nicht', async () => {
  const tid = receipt(null, 5000);
  await approve('vize', tid);
  const body = new FormData();
  for (const [k, v] of Object.entries({ _csrf: as.quaestor.csrf, kind: 'ausgabe', amount: '60', date: '2026-01-15', description: 'Testauslage', paid_by: 'privat', submitted_by: id.board })) body.set(k, String(v));
  await as.quaestor.request(`${FIN}/${tid}/bearbeiten`, { method: 'POST', body });
  assert.equal(getTx(tid).amount_cents, 6000);
  assert.equal(getTx(tid).status, 'offen');
  await approve('quaestor', tid);
  assert.equal(getTx(tid).status, 'offen');
});

test('Abrechnung: überwiesen wird erst nach zwei Freigaben von zwei Personen', async () => {
  const { eid, tid } = await closedEvent('Ablauf');
  const pay = () => as.quaestor.post(`${EVENTS}/${eid}/abrechnung/${id.board}/ueberwiesen`);
  await release('praes', eid, 'praes');
  await pay();
  assert.equal(settlement(eid)[0].paid_out_at, null, 'eine Freigabe reicht nicht');

  await release('quaestor', eid, 'quaestor');
  await pay();
  assert.ok(settlement(eid)[0].paid_out_at);
  assert.ok(getTx(tid).reimbursed_at);

  assert.equal((await as.vize.post(`${EVENTS}/${eid}/abrechnung/${id.board}/bestaetigen`)).status, 403, 'nur die Person selbst bestätigt');
  await as.board.post(`${EVENTS}/${eid}/abrechnung/${id.board}/bestaetigen`);
  assert.ok(settlement(eid)[0].confirmed_at);
});

test('Abrechnung: dieselbe Person gibt nicht beide Freigaben', async () => {
  const { eid } = await closedEvent('Vier Augen');
  await release('admin', eid, 'praes');
  await release('admin', eid, 'quaestor');
  assert.equal(getEvent(eid).approved_praes_by, id.admin);
  assert.equal(getEvent(eid).approved_quaestor_by, null);
});

test('Abrechnung: ohne Unterschrift gibt es keine Freigabe', async () => {
  const { eid } = await closedEvent('Unterschrift');
  await as.praes.post(`${EVENTS}/${eid}/freigeben`, { rolle: 'praes', drawing: '' });
  assert.equal(getEvent(eid).approved_praes_at, null);
});

test('ein Event mit ungeprüften Quittungen lässt sich nicht abschliessen', async () => {
  const eid = addEvent('Ungeprüft');
  receipt(eid, 1000);
  await as.praes.post(`${EVENTS}/${eid}/abschliessen`);
  assert.equal(getEvent(eid).closed_at, null);
});

// Der Betrag pro Person wird beim Abschluss festgehalten. Jede Änderung an einer enthaltenen Quittung würde ihn falsch machen.
for (const [what, change] of Object.entries({
  ablehnen: (tid) => as.vize.post(`${FIN}/${tid}/pruefen`, { action: 'ablehnen', comment: 'Test' }),
  zurücksetzen: (tid) => as.vize.post(`${FIN}/${tid}/pruefen`, { action: 'zuruecksetzen' }),
  löschen: (tid) => as.admin.post(`${FIN}/${tid}/loeschen`),
  'Betrag ändern': (tid) => edit(tid, { amount: '40' }),
  'anderem Event zuordnen': (tid) => edit(tid, { event_id: '' }),
  'auf Vereinskonto umstellen': (tid) => edit(tid, { paid_by: 'verein' }),
})) {
  test(`abgeschlossenes Event: Auslage kann man nicht mehr ${what}`, async () => {
    const { eid, tid } = await closedEvent(`Gesperrt: ${what}`);
    await change(tid);
    const t = getTx(tid);
    assert.ok(t, 'Quittung ist noch da');
    assert.deepEqual([t.status, t.amount_cents, t.event_id, t.paid_by], ['genehmigt', 10000, eid, 'privat']);
    // Nach dem Wiederöffnen geht es, und die neue Abrechnung stimmt
    await as.praes.post(`${EVENTS}/${eid}/oeffnen`);
    await change(tid);
    const after = getTx(tid);
    assert.ok(!after || after.status !== 'genehmigt' || after.event_id !== eid);
    if (after && after.status === 'offen') await approve('praes', tid);
    await as.praes.post(`${EVENTS}/${eid}/abschliessen`);
    const expected = db.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS s FROM transactions WHERE event_id = ? AND status = 'genehmigt' AND paid_by = 'privat'").get(eid).s;
    assert.equal(settlement(eid).reduce((s, x) => s + x.amount_cents, 0), expected);
  });
}

function edit(tid, changes) {
  const t = getTx(tid);
  const body = new FormData();
  const fields = { _csrf: as.admin.csrf, kind: 'ausgabe', amount: String(t.amount_cents / 100), date: t.date, description: t.description, event_id: t.event_id || '', paid_by: t.paid_by, submitted_by: t.submitted_by, ...changes };
  for (const [k, v] of Object.entries(fields)) body.set(k, String(v));
  return as.admin.request(`${FIN}/${tid}/bearbeiten`, { method: 'POST', body });
}

test('abgeschlossenes Event: Beschreibung einer Auslage bleibt änderbar, die Freigaben verfallen', async () => {
  const { eid, tid } = await closedEvent('Beschreibung');
  await release('praes', eid, 'praes');
  await release('quaestor', eid, 'quaestor');
  await edit(tid, { description: 'Neue Beschreibung' });
  assert.equal(getTx(tid).description, 'Neue Beschreibung');
  assert.equal(getEvent(eid).approved_praes_at, null);
  assert.equal(getEvent(eid).approved_quaestor_at, null);
});

test('eine schon zurückbezahlte Quittung kann man nicht mehr ablehnen oder zurücksetzen', async () => {
  const tid = receipt(null, 5000);
  await approve('vize', tid, 'schule');
  await as.quaestor.post(`${FIN}/${tid}/erstattet`);
  assert.ok(getTx(tid).reimbursed_at);
  await as.vize.post(`${FIN}/${tid}/pruefen`, { action: 'ablehnen', comment: 'Test' });
  await as.vize.post(`${FIN}/${tid}/pruefen`, { action: 'zuruecksetzen' });
  assert.equal(getTx(tid).status, 'genehmigt');
  // Zuerst die Zahlung zurücknehmen, dann geht es
  await as.quaestor.post(`${FIN}/${tid}/erstattet`, { undo: '1' });
  await as.vize.post(`${FIN}/${tid}/pruefen`, { action: 'zuruecksetzen' });
  assert.equal(getTx(tid).status, 'offen');
});

test('Schlussabrechnung zählt Budget und Zahlung der Schule nur einmal', () => {
  const { eventStatement } = require('../src/statement');
  const eid = addEvent('Budget');
  const bid = db.prepare("INSERT INTO budgets (title, scope, event_id, amount_cents) VALUES ('Budget', 'event', ?, 50000)").run(eid).lastInsertRowid;
  const ins = db.prepare(`INSERT INTO transactions (kind, amount_cents, date, description, event_id, budget_id, status, paid_by)
    VALUES (?, ?, '2026-01-15', 'Test', ?, ?, 'genehmigt', ?)`);
  ins.run('einnahme', 50000, eid, bid, null);
  ins.run('ausgabe', 20000, eid, bid, 'schule');
  const s = eventStatement(getEvent(eid));
  assert.deepEqual([s.incomeTotal, s.expenseTotal, s.rest], [50000, 20000, 30000]);
});

test('Kontostand: Was die Schule trägt, zählt nicht', () => {
  const { financeSummary } = require('../src/finance-summary');
  const before = financeSummary().balance;
  const ins = db.prepare("INSERT INTO transactions (kind, amount_cents, date, description, status, paid_by, refund_by) VALUES (?, ?, '2026-01-15', 'Test', ?, ?, ?)");
  ins.run('einnahme', 10000, 'genehmigt', null, null);
  ins.run('ausgabe', 3000, 'genehmigt', 'verein', null);
  ins.run('ausgabe', 1000, 'genehmigt', 'privat', 'verein');
  ins.run('ausgabe', 7000, 'genehmigt', 'privat', 'schule');
  ins.run('ausgabe', 9000, 'genehmigt', 'schule', null);
  ins.run('ausgabe', 500, 'offen', 'verein', null);
  assert.equal(financeSummary().balance - before, 6000);
});

test('Teilnahmebeiträge zählen erst nach der Genehmigung und nach einer Änderung erst nach einer neuen', async () => {
  const eid = addEvent('Beiträge', '2026-01-15', { fee_cents: 1500 });
  const guest = () => db.prepare("INSERT INTO guests (event_id, name) VALUES (?, 'Gast')").run(eid).lastInsertRowid;
  const feeTx = () => db.prepare('SELECT * FROM transactions WHERE source = ?').get(`eventfees:${eid}`);
  await as.board.post(`${EVENTS}/${eid}/gaeste/${guest()}/bezahlt`, { present: '1' });
  assert.deepEqual([feeTx().amount_cents, feeTx().status], [1500, 'offen']);
  assert.equal((await as.quaestor.post(`${FIN}/${feeTx().id}/pruefen`, { action: 'genehmigen' })).status, 403);
  await as.vize.post(`${FIN}/${feeTx().id}/pruefen`, { action: 'genehmigen' });
  assert.equal(feeTx().status, 'genehmigt');
  await as.board.post(`${EVENTS}/${eid}/gaeste/${guest()}/bezahlt`, { present: '1' });
  assert.deepEqual([feeTx().amount_cents, feeTx().status], [3000, 'offen']);
});

test('Event-Seite behauptet nicht, niemand habe etwas ausgelegt, wenn die Schule zurückzahlt', async () => {
  const eid = addEvent('Schule zahlt');
  const page = async () => (await as.praes.get(`${EVENTS}/${eid}`)).text;
  assert.match(await page(), /Bisher hat niemand etwas privat/);
  await approve('vize', receipt(eid, 12600), 'schule');
  await approve('vize', receipt(eid, 5000), 'verein');
  await as.quaestor.post(`${FIN}/${db.prepare('SELECT MAX(id) AS id FROM transactions').get().id}/erstattet`);
  const check = (text) => {
    assert.doesNotMatch(text, /Bisher hat niemand|Niemand hat für dieses Event/);
    assert.match(text, /126\.00<\/strong> zurück, davon sind CHF 126\.00 noch offen/);
    assert.match(text, /50\.00<\/strong> schon direkt überwiesen/);
  };
  check(await page());
  await as.praes.post(`${EVENTS}/${eid}/abschliessen`);
  assert.equal(settlement(eid).length, 0);
  check(await page());
});

test('was über die Event-Abrechnung überwiesen wurde, gilt nicht als direkt überwiesen', async () => {
  const { eid } = await closedEvent('Nicht doppelt');
  await release('praes', eid, 'praes');
  await release('quaestor', eid, 'quaestor');
  await as.quaestor.post(`${EVENTS}/${eid}/abrechnung/${id.board}/ueberwiesen`);
  assert.doesNotMatch((await as.praes.get(`${EVENTS}/${eid}`)).text, /schon direkt überwiesen/);
});

test('Finanzen zeigen, was man selbst noch zurückbekommt, von Schule und Verein', async () => {
  const { myMoney } = require('../src/money-overview');
  const before = myMoney(id.vize);
  const eid = addEvent('Eigenes Geld');
  const school = receipt(eid, 12600, { by: id.vize });
  await approve('quaestor', school, 'schule');
  await approve('quaestor', receipt(eid, 4000, { by: id.vize }), 'verein');
  receipt(eid, 999, { by: id.vize });
  // Rechnung an die Schule, vom Vize erfasst: Dieses Geld bekommt nicht er
  db.prepare(`INSERT INTO transactions (kind, amount_cents, date, description, event_id, status, reimburse, paid_by, submitted_by, created_by)
    VALUES ('ausgabe', 175000, '2026-01-15', 'Catering', ?, 'genehmigt', 0, 'schule', ?, ?)`).run(eid, id.vize, id.vize);
  const mine = myMoney(id.vize);
  assert.equal(mine.total - before.total, 16600);
  assert.equal(mine.pending - before.pending, 999);
  assert.match((await as.vize.get(FIN)).text, /Du bekommst noch zurück/);
  assert.doesNotMatch((await as.vize.get(`${FIN}/rueckerstattungen`)).text, /Catering/);

  const res = await as.vize.post(`${FIN}/rueckerstattungen`, { ids: school, back: 'finanzen' });
  assert.equal(res.location, FIN);
  assert.equal(myMoney(id.vize).total - before.total, 4000);
});

test('Stand des Events: Budget, Ausgaben und Quittungen in Prüfung', async () => {
  const { eventMoney } = require('../src/money-overview');
  const eid = addEvent('Stand');
  db.prepare("INSERT INTO budgets (title, scope, event_id, amount_cents) VALUES ('Budget', 'event', ?, 100000)").run(eid);
  await approve('quaestor', receipt(eid, 30000), 'schule');
  receipt(eid, 5000);
  const ev = eventMoney(eid);
  assert.deepEqual([ev.income, ev.spent, ev.pending, ev.left, ev.openTotal], [100000, 30000, 5000, 65000, 30000]);
  assert.match((await as.board.get(`${FIN}?event=${eid}`)).text, /noch übrig von/);
});

test('aktuell ist das letzte Event, bis für das nächste Geld im Spiel ist', () => {
  const { eventMoney } = require('../src/money-overview');
  const past = addEvent('Gerade vorbei', '2026-12-01');
  const next = addEvent('Kommt noch', '2999-01-01');
  assert.notEqual(eventMoney(null).event.id, next);
  assert.ok(past);
  db.prepare("INSERT INTO budgets (title, scope, event_id, amount_cents) VALUES ('Budget', 'event', ?, 100000)").run(next);
  assert.equal(eventMoney(null).event.id, next);
});

test('Quittung: JPG geht, HEIC (Fotoformat des iPhones) wird mit einem Hinweis abgelehnt', async () => {
  const send = (name) => {
    const body = new FormData();
    for (const [k, v] of Object.entries({ _csrf: as.board.csrf, amount: '12.50', date: '2026-01-15', description: name, paid_by: 'privat' })) body.set(k, v);
    body.set('receipt', new Blob(['Foto']), name);
    return as.board.request(`${FIN}/neu`, { method: 'POST', body });
  };
  await as.board.get(`${FIN}/neu`);
  assert.equal((await send('beleg.jpg')).status, 302);
  const res = await send('beleg.HEIC');
  assert.equal(res.status, 400);
  assert.match(res.text, /als JPG/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE description = 'beleg.HEIC'").get().n, 0);
});
