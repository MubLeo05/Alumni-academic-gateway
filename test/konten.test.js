'use strict';
// Konto wechseln («Ansicht als …») geht nur unter Admin → Benutzer, und die Liste lässt sich sortieren
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { db, startSite, addUser, Visitor } = require('./helpers');

const USERS = '/mitgliederbereich/admin/benutzer';
const id = {};
let admin;
let board;

before(async () => {
  const origin = await startSite();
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
