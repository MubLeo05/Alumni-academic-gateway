'use strict';
// Konto wechseln («Ansicht als …») geht nur unter Admin → Benutzer, und die Liste lässt sich sortieren
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { db, startSite, addUser, Visitor } = require('./helpers');

const USERS = '/mitgliederbereich/admin/benutzer';
const id = {};
let origin;
let admin;
let board;

before(async () => {
  origin = await startSite();
  id.member = addUser('a.mitglied', { type: 'mitglied' });
  id.school = addUser('b.schule', { type: 'schule' });
  id.board = addUser('c.vorstand', { position: 'quaestor' });
  id.admin2 = addUser('d.admin', { role: 'admin' });
  id.old = addUser('e.alt');
  db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(id.old);
  db.prepare("UPDATE users SET must_change_password = 0, password_hash = (SELECT password_hash FROM users WHERE id = ?) WHERE username = 'test.admin'").run(id.board);
  admin = await new Visitor(origin).login('test.admin');
  board = await new Visitor(origin).login('c.vorstand');
});

const switchTo = async (who, uid) => {
  await who.get('/mitgliederbereich/konto'); // jeder Kontowechsel macht alte Formulare ungültig
  return who.post(`${USERS}/${uid}/ansicht`);
};
const viewing = async (who) => (await who.get('/mitgliederbereich/konto')).text.includes('impersonation-bar');
const setTestPhase = (on) => db.prepare("INSERT INTO settings (key, value) VALUES ('test_phase', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(on ? '1' : '0');

test('In der Leiste gibt es keine Kontoauswahl mehr, und der alte Weg ist zu', async () => {
  assert.doesNotMatch((await admin.get('/mitgliederbereich')).text, /switch-user|benutzer\/\d+\/ansicht/);
  await admin.post('/mitgliederbereich/ansicht', { user_id: id.board });
  assert.equal(await viewing(admin), false);
});

test('Der Admin wechselt in der Benutzerliste und kommt dorthin zurück', async () => {
  for (const [uid, kind] of [[id.member, 'Vereinsmitglied'], [id.school, 'Schule'], [id.board, 'Vorstand, Quästor']]) {
    assert.equal((await switchTo(admin, uid)).location, '/mitgliederbereich');
    assert.ok((await admin.get('/mitgliederbereich/konto')).text.includes(`(${kind})`), kind);
    assert.equal((await admin.post('/mitgliederbereich/ansicht/beenden')).location, USERS);
    assert.equal(await viewing(admin), false);
  }
});

test('Aus einem fremden Konto geht es nicht direkt ins nächste, auch nicht in der Testphase', async (t) => {
  t.after(() => setTestPhase(false));
  for (const phase of [false, true]) {
    setTestPhase(phase);
    await switchTo(admin, id.admin2);
    assert.doesNotMatch((await admin.get(USERS)).text, /benutzer\/\d+\/ansicht/);
    await switchTo(admin, id.board);
    assert.match((await admin.get('/mitgliederbereich/konto')).text, /impersonation-bar[\s\S]*Test d\.admin/);
    await admin.post('/mitgliederbereich/ansicht/beenden');
  }
});

test('Ohne Admin-Recht, zu deaktivierten Konten und zu sich selbst gibt es keinen Wechsel', async () => {
  assert.equal((await switchTo(board, id.member)).status, 403);
  assert.equal(await viewing(board), false);
  await switchTo(admin, id.old);
  assert.equal(await viewing(admin), false);
  await switchTo(admin, db.prepare("SELECT id FROM users WHERE username = 'test.admin'").get().id);
  assert.equal(await viewing(admin), false);
});

test('Die Liste lässt sich nach Art und Name sortieren und nach Art filtern', async () => {
  const names = async (query) => [...(await admin.get(USERS + query)).text.matchAll(/<td><strong>Test (\w)\./g)].map((m) => m[1]).join('');
  assert.equal(await names(''), 'cdeab');
  assert.equal(await names('?sortieren=name'), 'abcde');
  assert.equal(await names('?art=mitglied'), 'a');
  assert.equal(await names('?art=vorstand&sortieren=name'), 'cde');
});

test('neues Passwort am Computer der Website: Link aus dem Projektordner, auch nach Sperre und mit offenem Login', async () => {
  const uid = addUser('laptop');
  const run = (...args) => new Promise((resolve) => {
    execFile(process.execPath, [path.join(__dirname, '..', 'scripts', 'new-password.js'), ...args], { env: { ...process.env, NO_BROWSER: '1' } },
      (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
  });
  assert.match((await run('gibt-es-nicht')).stderr, /kein aktives Konto/);
  assert.match((await run()).stderr, /mehrere Admin-Konten/);
  db.prepare("UPDATE users SET role = 'vorstand' WHERE username = 'd.admin'").run();
  assert.match((await run()).stdout, /«test\.admin»/, 'ohne Angabe das Admin-Konto');

  const v = await new Visitor(origin).login('laptop');
  const locked = new Visitor(origin);
  await locked.get('/mitgliederbereich/login');
  for (let i = 0; i < 8; i++) await locked.post('/mitgliederbereich/login', { username: 'laptop', password: 'falsch' });
  await locked.post('/mitgliederbereich/login', { username: 'laptop', password: 'nur-fuer-tests' });
  assert.match((await locked.get('/mitgliederbereich/login')).text, /Zu viele Fehlversuche/);

  const { stdout } = await run('laptop');
  const link = new URL(/http:\S+/.exec(stdout)[0]);
  const page = await v.get(link.pathname + link.search);
  assert.match(page.text, /Benutzername: <strong>laptop/);
  const password = 'Kaktus Velo Mond';
  await v.post('/mitgliederbereich/passwort-neu', { schluessel: link.searchParams.get('schluessel'), password, password2: password });
  assert.match((await v.get('/mitgliederbereich/login')).text, /name="username" value="laptop"/, 'abgemeldet, Name steht schon da');
  assert.equal((await v.post('/mitgliederbereich/login', { username: 'laptop', password })).location, '/mitgliederbereich');
  assert.equal(db.prepare('SELECT must_change_password AS m FROM users WHERE id = ?').get(uid).m, 0);
});
