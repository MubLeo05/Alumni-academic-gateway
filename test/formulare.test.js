'use strict';
// Formulare: mehrfach absenden, abgelaufene Seite, Eingaben behalten, Fehlerseiten
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { db, startSite, addUser, addEvent, Visitor } = require('./helpers');
const { today, str } = require('../src/helpers');
const { exportTo } = require('../src/pages');

let origin;
let event;
const count = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const visit = async (url) => { const v = new Visitor(origin); await v.get(url); return v; };
const MESSAGE = { name: 'Anna', email: 'anna@example.com', message: 'Hallo' };
const MEMBER = { first_name: 'Anna', last_name: 'Muster', email: 'anna@example.com', age: '18', consent: '1' };
const SIGNUP = { first_name: 'Anna', last_name: 'Muster', email: 'anna@example.com', fee_cents: '1500', commit: '1' };

before(async () => {
  origin = await startSite();
  event = addEvent('Sommerfest', `${Number(today().slice(0, 4)) + 1}-06-15`, { is_public: 1, signup_open: 1, fee_cents: 1500 });
  addUser('vorstand');
  addUser('mitglied', { type: 'mitglied' });
  addUser('schule', { type: 'schule' });
});

test('mehrere Klicks auf «Senden» speichern nur einmal, und alle Antworten zeigen «Danke»', async () => {
  for (const [url, table, fields] of [['/kontakt', 'messages', MESSAGE], ['/mitglied-werden', 'applications', MEMBER], [`/anlaesse/${event}/anmelden`, 'guests', SIGNUP]]) {
    const v = await visit(url);
    const n = count(table);
    const answers = await v.postTimes(3, url, fields);
    assert.equal(count(table), n + 1, url);
    for (const a of answers) {
      assert.equal(a.status, 302, url);
      assert.match((await v.get(a.location)).text, /pub-thanks/, url);
    }
  }
});

test('eine neu geöffnete Seite darf dasselbe nochmals schicken', async () => {
  const v = await visit('/kontakt');
  const n = count('messages');
  await v.postTimes(1, '/kontakt', MESSAGE);
  await v.get('/kontakt');
  await v.postTimes(1, '/kontakt', MESSAGE);
  assert.equal(count('messages'), n + 2);
});

test('mehrere Klicks beim Anmelden und Abmelden: Man ist genau einmal an- und abgemeldet', async () => {
  const v = await visit('/mitgliederbereich/login');
  const answers = await v.postTimes(3, '/mitgliederbereich/login', { username: 'vorstand', password: 'nur-fuer-tests' });
  assert.deepEqual(answers.map((a) => a.location), Array(3).fill('/mitgliederbereich'));
  assert.equal((await v.get('/mitgliederbereich/konto')).status, 200);
  const out = await v.postTimes(3, '/mitgliederbereich/logout');
  assert.deepEqual(out.map((a) => a.location), Array(3).fill('/mitgliederbereich/login'));
});

test('mehrere Klicks im Mitgliederbereich, auch mit Datei: eine Quittung', async () => {
  const v = await (new Visitor(origin)).login('mitglied');
  await v.get('/mitgliederbereich/finanzen/neu');
  const n = count('transactions');
  const files = () => fs.readdirSync(path.join(process.env.DATA_DIR, 'uploads')).length;
  const before = files();
  const send = () => {
    const body = new FormData();
    for (const [k, val] of Object.entries({ _csrf: v.csrf, kind: 'ausgabe', paid_by: 'privat', amount: '12.50', date: '2026-01-10', description: 'Getränke', category: 'Verpflegung' })) body.set(k, val);
    body.set('receipt', new Blob(['%PDF-1.4 Test'], { type: 'application/pdf' }), 'beleg.pdf');
    return fetch(`${origin}/mitgliederbereich/finanzen/neu`, { method: 'POST', body, redirect: 'manual', headers: { Cookie: v.cookie } });
  };
  const answers = await Promise.all([send(), send(), send()]);
  assert.deepEqual(answers.map((a) => a.status), [302, 302, 302]);
  assert.equal(count('transactions'), n + 1);
  await new Promise((r) => { setTimeout(r, 100); });
  assert.equal(files(), before + 1);
});

test('abgelaufene Seite: nichts wird gespeichert, die Eingaben bleiben, danach klappt es', async () => {
  for (const [url, table, fields] of [['/kontakt', 'messages', { ...MESSAGE, message: 'Langer Text' }], ['/mitglied-werden', 'applications', { ...MEMBER, message: 'Langer Text' }], [`/anlaesse/${event}/anmelden`, 'guests', { ...SIGNUP, first_name: 'Langer Text' }]]) {
    const n = count(table);
    const v = new Visitor(origin); // ohne Cookie und Schlüssel
    const res = await v.post(url, fields);
    assert.equal(res.status, 403, url);
    assert.match(res.text, /Deine Eingaben sind noch da/, url);
    assert.match(res.text, /Langer Text/, url);
    assert.equal(count(table), n, url);
    assert.equal((await v.post(url, fields)).status, 302, url);
    assert.equal(count(table), n + 1, url);
  }
  const login = await new Visitor(origin).post('/mitgliederbereich/login', { username: 'vorstand', password: 'nur-fuer-tests' });
  assert.equal(login.status, 403);
  assert.match(login.text, /value="vorstand"/);
});

test('«Danke» erscheint nur nach dem eigenen Absenden und bleibt beim Neuladen', async () => {
  for (const url of ['/kontakt', '/mitglied-werden']) assert.doesNotMatch((await new Visitor(origin).get(`${url}?danke=1`)).text, /pub-thanks/);
  const v = await visit('/kontakt');
  const { location } = await v.post('/kontakt', MESSAGE);
  for (let i = 0; i < 2; i++) assert.match((await v.get(location)).text, /pub-thanks/);
  assert.doesNotMatch((await new Visitor(origin).get(location)).text, /pub-thanks/);
});

test('dieselbe Person kann sich nicht zweimal für einen Anlass anmelden', async () => {
  const url = `/anlaesse/${event}/anmelden`;
  const v = await visit(url);
  await v.post(url, { ...SIGNUP, first_name: 'Carla' });
  const n = count('guests');
  const res = await v.post(url, { ...SIGNUP, first_name: 'carla', email: 'ANNA@example.com' });
  assert.equal(res.status, 400);
  assert.match(res.text, /gibt es schon eine Anmeldung/);
  assert.equal(count('guests'), n);
});

test('Häkchen bleiben nach einer Fehlermeldung, ausser wenn der Beitrag geändert wurde', async () => {
  const v = await visit('/mitglied-werden');
  assert.match((await v.post('/mitglied-werden', { ...MEMBER, phone: 'abc' })).text, /name="consent"[^>]* checked/);
  const url = `/anlaesse/${event}/anmelden`;
  assert.match((await v.post(url, { ...SIGNUP, email: 'falsch' })).text, /name="commit"[^>]* checked/);
  assert.doesNotMatch((await v.post(url, { ...SIGNUP, fee_cents: '1000' })).text, /name="commit"[^>]* checked/);
});

test('Zeilenumbrüche zählen als ein Zeichen, lange Nachrichten bleiben ganz', async () => {
  const text = `${'zeile\r\n'.repeat(600)}ENDE`;
  assert.ok(str(text, 4000).endsWith('ENDE'));
  assert.equal(str('a\r\nb'), 'a\nb');
});

test('mehr als fünf Personen im selben Netz können Mitglied werden', async () => {
  for (let i = 0; i < 8; i++) assert.equal((await (await visit('/mitglied-werden')).post('/mitglied-werden', { ...MEMBER, first_name: `P${i}` })).status, 302);
});

test('zu grosse Formulare zeigen eine normale Fehlerseite ohne Programmcode', async () => {
  const res = await (await visit('/kontakt')).post('/kontakt', { message: 'a'.repeat(600000) });
  assert.equal(res.status, 413);
  assert.match(res.text, /zu viel Text/);
  assert.match(res.text, /class="pub-nav"/);
  assert.doesNotMatch(res.text, /node_modules|\.ejs|at .*\.js/);
});

test('falsche Adressen und Schrägstriche am Ende funktionieren auch mit Login', async () => {
  for (const name of ['mitglied', 'schule']) {
    const v = await new Visitor(origin).login(name);
    assert.equal((await v.get('/verein/')).status, 200, name);
    assert.equal((await v.get('/gibt-es-nicht')).status, 404, name);
    for (const url of ['/finanzen', '/finanzen/', '/admin/benutzer', '/mitglieder/']) {
      assert.equal((await v.get(`/mitgliederbereich${url}`)).status, 403, `${name} ${url}`);
      assert.equal((await v.get(`/Mitgliederbereich${url}`)).status, 403, `${name} gross ${url}`);
    }
  }
  const school = await new Visitor(origin).login('schule');
  assert.doesNotMatch((await school.get('/anlaesse')).text, /Jetzt anmelden/);
  assert.equal((await school.get(`/anlaesse/${event}/anmelden/`)).status, 403);
  assert.equal((await school.post(`/anlaesse/${event}/anmelden`, SIGNUP)).status, 403);
});

test('Adressen der GitHub-Kopie führen auf die richtige Seite', async () => {
  const expected = { '/index.html': '/', '/verein.html': '/verein', '/anlaesse/3.html': '/anlaesse/3', '/anlaesse/3-anmelden.html': '/anlaesse/3/anmelden' };
  for (const [from, to] of Object.entries(expected)) assert.equal((await new Visitor(origin).get(from)).location, to);
});

test('nach dem Umzug leitet jede Seite der Kopie auf die neue Adresse weiter', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aag-umzug-'));
  process.env.PAGES_MOVED_TO = 'https://alumni.example.ch/';
  try {
    const files = await exportTo(dir, origin);
    assert.ok(!files.some((f) => /^(fotos|static)\//.test(f)));
    assert.match(fs.readFileSync(path.join(dir, 'verein.html'), 'utf8'), /url=https:\/\/alumni\.example\.ch\/verein"/);
    assert.match(fs.readFileSync(path.join(dir, `anlaesse/${event}-anmelden.html`), 'utf8'), new RegExp(`url=https://alumni\\.example\\.ch/anlaesse/${event}/anmelden"`));
  } finally {
    delete process.env.PAGES_MOVED_TO;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
