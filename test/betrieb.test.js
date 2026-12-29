'use strict';
// Betrieb im Internet (PUBLIC_URL), Datensicherung, Umzug, Login mit Sperren und Code-App, Regeln beim Austritt und Löschen
process.env.PUBLIC_URL = 'https://www.beispiel.ch';
process.env.VAULT_KEY = 'ab'.repeat(32);
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { db, startSite, addUser, addEvent, Visitor } = require('./helpers');
const { readPublicUrl, readTrustProxy } = require('../src/online');
const { passwordProblem } = require('../src/password-rules');
const { reviewStamp } = require('../src/helpers');
const { encrypt } = require('../src/vault');
const { stripJpeg } = require('../src/photos');
const { redirectFiles } = require('../src/pages');
const Totp = require('../src/totp');
const Reset = require('../src/password-reset');
const Backup = require('../src/backup');

const M = '/mitgliederbereich';
const PASSWORD = 'nur-fuer-tests';
let origin;
const tempDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aag-betrieb-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** Besucher über den vorgeschalteten Server mit HTTPS */
class Online extends Visitor {
  constructor(ip = '203.0.113.1') { super(origin); this.ip = ip; }

  request(url, options = {}) {
    return super.request(url, { ...options, headers: { 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': this.ip, ...options.headers } });
  }
}
const visit = (ip) => new Online(ip);
const flashOf = async (v) => (/class="flash [^>]*>([^<]+)/.exec((await v.get(`${M}/konto`)).text) || [])[1] || '';
const setting = (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
const addMember = (name) => Number(db.prepare("INSERT INTO members (name, first_name, last_name, joined_at) VALUES (?, ?, ?, '2025-01-01')").run(name, ...name.split(' ')).lastInsertRowid);

before(async () => {
  origin = await startSite();
  addUser('admin2', { role: 'admin' });
  addUser('vorstand');
  addUser('quaestor', { position: 'quaestor' });
});

test('online: ohne HTTPS gibt es eine Weiterleitung oder eine klare Meldung, mit HTTPS sichere Cookies', async () => {
  const http = await fetch(`${origin}/verein?a=1`, { redirect: 'manual', headers: { 'X-Forwarded-Proto': 'http' } });
  assert.equal(http.headers.get('location'), 'https://www.beispiel.ch/verein?a=1');
  assert.equal((await fetch(origin)).status, 403);
  assert.equal(await (await fetch(`${origin}/gesund`)).text(), 'ok\n');
  const https = await fetch(`${origin}/kontakt`, { headers: { 'X-Forwarded-Proto': 'https' } });
  assert.match(https.headers.getSetCookie()[0], /; Secure/);
  assert.ok(https.headers.get('strict-transport-security'));
});

test('Einstellungen werden streng gelesen', () => {
  assert.equal(readPublicUrl('https://a.ch/'), 'https://a.ch');
  for (const wrong of ['a.ch', 'http://a.ch', 'https://a.ch/seite']) assert.throws(() => readPublicUrl(wrong), /PUBLIC_URL/);
  assert.deepEqual(['', '2', 'true', 'false', '0'].map(readTrustProxy), [1, 2, 1, 'loopback', 'loopback']);
});

test('Seiten ohne Formular legen keine Sitzung an, interne Seiten werden nicht gespeichert', async () => {
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n;
  const n = count();
  for (const url of ['/', '/verein', '/anlaesse', '/impressum', '/gibt-es-nicht', '/robots.txt']) await visit().get(url);
  assert.equal(count(), n);
  const login = await fetch(`${origin}${M}/login`, { headers: { 'X-Forwarded-Proto': 'https' } });
  assert.deepEqual([login.headers.get('cache-control'), login.headers.get('x-robots-tag')], ['no-store', 'noindex']);
  assert.match((await visit().get('/sitemap.xml')).text, /<loc>https:\/\/www\.beispiel\.ch\/verein<\/loc>/);
});

test('eingeloggte Mitglieder und die Schule sehen öffentliche Seiten auch mit Schrägstrich, intern bleibt gesperrt', async () => {
  addUser('leser', { type: 'mitglied' });
  addUser('schule', { type: 'schule' });
  for (const name of ['leser', 'schule']) {
    const v = await visit().login(name);
    assert.equal((await v.get('/verein/')).status, 200);
    assert.equal((await v.get('/gibt-es-nicht')).status, 404);
    assert.notEqual((await v.get(`${M}/`)).status, 403);
    for (const url of [`${M}/finanzen`, `${M}/finanzen/`, '/Mitgliederbereich/finanzen', '/MITGLIEDERBEREICH/mitglieder/', `${M}/admin/benutzer/`]) assert.equal((await v.get(url)).status, 403, `${name} ${url}`);
    for (const url of ['//mitgliederbereich/finanzen', '/%6ditgliederbereich/finanzen', '/mitgliederbereich%2Ffinanzen']) assert.doesNotMatch((await v.get(url)).text, /Kontostand/, `${name} ${url}`);
  }
});

test('leicht zu erratende Passwörter werden abgelehnt', () => {
  const user = { username: 'l.muster', display_name: 'Lea Muster' };
  for (const weak of ['1234567890', 'alumni2026', 'Passwort123456', 'aaaaaaaaaaaa', 'LeaMuster2026!', 'academicgateway1', 'qwertzuiop1']) assert.ok(passwordProblem(weak, user), weak);
  for (const good of ['Kaktus Velo Mond Teig', 'nur-fuer-tests', 'xK7mPq2RtW9bZc']) assert.equal(passwordProblem(good, user), null, good);
});

test('Raten im Passwort-Speicher und unter «Mein Konto» wird gesperrt', async () => {
  const v = await visit().login('vorstand');
  for (let i = 0; i < 4; i++) {
    await v.post(`${M}/passwoerter/entsperren`, { password: `falsch${i}` });
    await v.post(`${M}/konto/passwort`, { current: `falsch${i}`, password: 'Kaktus Velo Mond', password2: 'Kaktus Velo Mond' });
  }
  const res = await v.post(`${M}/passwoerter/entsperren`, { password: PASSWORD });
  assert.equal(res.status, 401);
  assert.match(res.text, /Zu viele Fehlversuche/);
});

test('Code-App: einrichten, mit Code anmelden, jeder Code gilt einmal, Raten wird gesperrt', async () => {
  // Beispiel aus RFC 6238
  assert.equal(Totp.codeAt('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 1), '287082');
  const uid = addUser('mitcode');
  const v = await visit().login('mitcode');
  await v.post(`${M}/konto/code-app`, { aktion: 'start', current: PASSWORD });
  const secret = /<strong>([A-Z2-7 ]{32,})<\/strong>/.exec((await v.get(`${M}/konto`)).text)[1].replace(/ /g, '');
  const now = Math.floor(Date.now() / 30000);
  await v.post(`${M}/konto/code-app`, { aktion: 'bestaetigen', code: Totp.codeAt(secret, now) });
  assert.ok(Totp.hasTotp(uid));

  const w = visit();
  await w.get(`${M}/login`);
  assert.equal((await w.post(`${M}/login`, { username: 'mitcode', password: PASSWORD })).location, `${M}/login/code`);
  assert.equal((await w.get(`${M}/konto`)).location, `${M}/login`, 'ohne Code noch nicht eingeloggt');
  await w.get(`${M}/login/code`);
  assert.equal((await w.post(`${M}/login/code`, { code: Totp.codeAt(secret, now) })).status, 401, 'schon benutzt');
  assert.equal((await w.post(`${M}/login/code`, { code: Totp.codeAt(secret, now + 1) })).location, M);
  assert.equal((await w.get(`${M}/konto`)).status, 200);

  const x = visit();
  await x.get(`${M}/login`);
  await x.post(`${M}/login`, { username: 'mitcode', password: PASSWORD });
  await x.get(`${M}/login/code`);
  for (let i = 0; i < 6; i++) await x.post(`${M}/login/code`, { code: '000000' });
  assert.match((await x.post(`${M}/login/code`, { code: '000000' })).text, /Zu viele Fehlversuche/);
});

test('Passwort vergessen: Link gilt einmal, beendet alte Logins und verrät keine Konten', async () => {
  const uid = addUser('vergesslich');
  db.prepare("UPDATE users SET email = 'v@example.com' WHERE id = ?").run(uid);
  assert.equal((await visit().get(`${M}/passwort-vergessen`)).location, `${M}/login`, 'ohne Postfach nicht verfügbar');
  setting('mail_username', 'x'); setting('mail_host', '127.0.0.1'); setting('mail_imap_host', ''); setting('mail_password_enc', encrypt('x'));

  const answers = [];
  for (const name of ['vergesslich', 'gibt-es-nicht']) {
    const v = visit();
    await v.get(`${M}/passwort-vergessen`);
    answers.push((await v.post(`${M}/passwort-vergessen`, { name })).text);
  }
  assert.equal(answers[0], answers[1]);

  const old = await visit().login('vergesslich');
  const token = Reset.createToken(uid);
  const v = visit();
  await v.get(`${M}/passwort-neu?schluessel=${token}`);
  const set = (password) => v.post(`${M}/passwort-neu`, { schluessel: token, password, password2: password });
  assert.equal((await set('alumni2026')).status, 400);
  await set('Kaktus Velo Mond');
  assert.equal((await old.get(`${M}/konto`)).location, `${M}/login`);
  const hash = () => db.prepare('SELECT password_hash FROM users WHERE id = ?').get(uid).password_hash;
  const now = hash();
  await set('Anderer Satz Mit Wort');
  assert.equal(hash(), now, 'zweites Mal ungültig');

  // E-Mail ändern nur mit Passwort
  const b = await visit().login('quaestor');
  await b.post(`${M}/konto/profil`, { display_name: 'Test quaestor', email: 'fremd@example.com' });
  assert.match(await flashOf(b), /richtiges Passwort/);
  await b.post(`${M}/konto/profil`, { display_name: 'Test quaestor', email: 'q@example.com', current: PASSWORD });
  assert.equal(db.prepare("SELECT email FROM users WHERE username = 'quaestor'").get().email, 'q@example.com');
});

test('genehmigt wird nur, was auf der Seite stand', async () => {
  const by = addUser('kauft');
  const tid = Number(db.prepare("INSERT INTO transactions (kind, amount_cents, date, description, paid_by, submitted_by, created_by) VALUES ('ausgabe', 5000, '2026-01-15', 'Pizza', 'privat', ?, ?)").run(by, by).lastInsertRowid);
  const row = () => db.prepare('SELECT * FROM transactions WHERE id = ?').get(tid);
  const q = await visit().login('quaestor');
  const seen = /name="seen" value="(\w+)"/.exec((await q.get(`${M}/finanzen/${tid}`)).text)[1];
  assert.match((await q.get(`${M}/finanzen/pruefen`)).text, new RegExp(`name="seen_${tid}" value="${seen}"`));
  db.prepare('UPDATE transactions SET amount_cents = 500000 WHERE id = ?').run(tid);
  await q.post(`${M}/finanzen/${tid}/pruefen`, { action: 'genehmigen', refund_by: 'verein', seen });
  await q.post(`${M}/finanzen/pruefen`, { ids: tid, refund_all: 'verein', [`seen_${tid}`]: seen });
  assert.equal(row().status, 'offen');
  await q.post(`${M}/finanzen/${tid}/pruefen`, { action: 'genehmigen', refund_by: 'verein', seen: reviewStamp(row()) });
  assert.equal(row().status, 'genehmigt');
});

test('ein abgeschlossenes Event lässt sich nicht löschen', async () => {
  const eid = addEvent('Fertig', '2026-01-10', { closed_at: '2026-01-11 10:00:00' });
  const a = await visit().login('admin2');
  const exists = () => !!db.prepare('SELECT 1 FROM events WHERE id = ?').get(eid);
  await a.post(`${M}/events/${eid}/loeschen`);
  assert.ok(exists());
  db.prepare('UPDATE events SET closed_at = NULL WHERE id = ?').run(eid);
  await a.post(`${M}/events/${eid}/loeschen`);
  assert.ok(!exists());
});

test('Austritt beendet das Login, und die Verknüpfung mit Mitgliedern ist während einer Wahl gesperrt', async () => {
  const mid = addMember('Mia Austritt');
  const uid = addUser('mia', { type: 'mitglied', memberId: mid });
  const mia = await visit().login('mia');
  const a = await visit().login('admin2');
  const link = (id) => db.prepare('SELECT member_id FROM users WHERE id = ?').get(id).member_id;

  const own = db.prepare("SELECT id FROM users WHERE username = 'admin2'").get().id;
  await a.post(`${M}/admin/benutzer/${own}`, { display_name: 'Test admin2', account_type: 'vorstand', is_admin: '1', active: '1', member_id: addMember('Max Fremd') });
  assert.equal(link(own), null, 'eigenes Konto');
  const vote = db.prepare("INSERT INTO member_votes (kind, mode, title, status, ends_on) VALUES ('sach', 'ura', 'T', 'offen', '2999-01-01')").run().lastInsertRowid;
  const unlink = () => a.post(`${M}/admin/benutzer/${uid}`, { display_name: 'Test mia', account_type: 'mitglied', active: '1', member_id: '' });
  await unlink();
  assert.equal(link(uid), mid, 'während der Wahl');
  db.prepare('DELETE FROM member_votes WHERE id = ?').run(vote);

  await a.post(`${M}/mitglieder/${mid}`, { first_name: 'Mia', last_name: 'Austritt', phone: '+41 79 000 00 00', member_type: 'ordentlich', active: '0' });
  assert.equal(db.prepare('SELECT active FROM users WHERE id = ?').get(uid).active, 0);
  assert.equal((await mia.get(M)).location, `${M}/login`);
});

test('Konto löschen: ganz, oder nur der Name bleibt für die Buchhaltung', async () => {
  const a = await visit().login('admin2');
  const free = addUser('ohne.buchung', { type: 'mitglied' });
  const booked = addUser('mit.buchung', { type: 'mitglied' });
  db.prepare("UPDATE users SET email = 'x@example.com' WHERE id = ?").run(booked);
  db.prepare("INSERT INTO transactions (kind, amount_cents, date, description, paid_by, submitted_by) VALUES ('ausgabe', 100, '2026-01-15', 'x', 'privat', ?)").run(booked);
  const get = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  await a.post(`${M}/admin/benutzer/${free}/loeschen`);
  assert.ok(get(free), 'aktive Konten nicht');
  db.prepare('UPDATE users SET active = 0 WHERE id IN (?, ?)').run(free, booked);
  for (const id of [free, booked]) await a.post(`${M}/admin/benutzer/${id}/loeschen`);
  assert.equal(get(free), undefined);
  assert.deepEqual([get(booked).display_name, get(booked).email, get(booked).password_hash], ['Test mit.buchung', null, '!']);
});

test('Sicherung enthält die neusten Einträge, keine Logins, und lässt sich zurückspielen', async (t) => {
  const photos = path.join(process.env.DATA_DIR, 'fotos');
  fs.writeFileSync(path.join(photos, 'probe.jpg'), 'x');
  db.prepare("INSERT INTO messages (name, email, message) VALUES ('Neu', 'n@example.com', 'gerade eben')").run();
  assert.equal(await Backup.runBackup(), null);
  assert.equal(await Backup.runBackup(), null, 'zweites Mal am gleichen Tag');
  const { last, dir } = Backup.backupState();
  const target = path.join(tempDir(t), 'neu');
  const files = path.join(dir, 'dateien');
  Backup.buildDataDir(target, path.join(dir, `gateway-${last}.db`), files, null);
  const copy = new DatabaseSync(path.join(target, 'gateway.db'));
  assert.equal(copy.prepare("SELECT COUNT(*) AS n FROM messages WHERE name = 'Neu'").get().n, 1);
  assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
  copy.close();
  assert.ok(fs.existsSync(path.join(target, 'fotos', 'probe.jpg')));
  assert.throws(() => Backup.buildDataDir(target, path.join(dir, `gateway-${last}.db`), files, null), /nicht leer/);

  // Gelöschte Fotos verschwinden nach der Frist auch aus der Sicherung
  fs.unlinkSync(path.join(photos, 'probe.jpg'));
  const kept = path.join(files, 'fotos', 'probe.jpg');
  await Backup.runBackup();
  assert.ok(fs.existsSync(kept));
  const old = new Date(Date.now() - (Backup.KEEP_DAYS + 1) * 86400000);
  fs.utimesSync(kept, old, old);
  await Backup.runBackup();
  assert.ok(!fs.existsSync(kept));
});

test('ohne oder mit falschem Schlüssel startet die Website nicht, und ein besetzter Port ist ein Fehler', (t) => {
  const dir = path.join(tempDir(t), 'umzug');
  Backup.exportForMove(dir);
  const probe = new DatabaseSync(path.join(dir, 'gateway.db'));
  probe.prepare("INSERT INTO vault_entries (service, secret_enc) VALUES ('Test', ?)").run(encrypt('geheim'));
  probe.close();
  const start = (env) => {
    const e = { ...process.env, DATA_DIR: dir, PORT: new URL(origin).port, ...env };
    if (!e.VAULT_KEY) delete e.VAULT_KEY;
    return spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: e, encoding: 'utf8', timeout: 20000 });
  };
  const missing = start({ VAULT_KEY: '' });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Schlüssel des Passwort-Speichers fehlt/);
  assert.ok(!fs.existsSync(path.join(dir, 'vault.key')), 'kein neuer Schlüssel angelegt');
  assert.match(start({ VAULT_KEY: 'cd'.repeat(32) }).stderr, /passt nicht zu dieser Datenbank/);
  const busy = start({});
  assert.equal(busy.status, 1);
  assert.match(busy.stderr, /schon besetzt/);
});

test('Fotos: Angaben im Hauptbild und angehängte Bilder verschwinden', () => {
  const seg = (m, text) => { const b = Buffer.from(text); return Buffer.concat([Buffer.from([0xff, m, 0, b.length + 2]), b]); };
  const image = (exif) => Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe1, exif), seg(0xdb, 'tabelle'), seg(0xda, 'kopf'), Buffer.from([1, 0xff, 0, 2, 0xff, 0xd3, 3]), seg(0xda, 'zwei'), Buffer.from([4, 5, 0xff, 0xd9])]);
  const clean = stripJpeg(Buffer.concat([image('Exif ORT'), image('Exif ORT')]));
  assert.ok(!clean.includes('ORT'));
  assert.deepEqual(clean, Buffer.concat([image('').subarray(0, 2), image('').subarray(6)]));
  assert.equal(stripJpeg(Buffer.from('kein Bild')), null);
});

test('die Kopie auf GitHub kann auf die neue Adresse weiterleiten', () => {
  const files = redirectFiles(['index.html', '404.html', 'verein.html', 'anlaesse/3-anmelden.html', 'fotos/a.jpg'], 'https://www.beispiel.ch');
  assert.deepEqual([...files.keys()].sort(), ['.nojekyll', '404.html', 'anlaesse/3-anmelden.html', 'index.html', 'verein.html']);
  assert.match(files.get('anlaesse/3-anmelden.html').toString(), /url=https:\/\/www\.beispiel\.ch\/anlaesse\/3\/anmelden"/);
});
