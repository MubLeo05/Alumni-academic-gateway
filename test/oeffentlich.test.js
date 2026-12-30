'use strict';
// Öffentliche Website, Anmeldungen, Zugriffsrechte und die Kopie für GitHub Pages
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { db, startSite, addUser, addEvent, Visitor } = require('./helpers');
const { today, isIsoDate, parseAmount } = require('../src/helpers');
const { exportTo, pagesUrl } = require('../src/pages');
const { PHOTO_DIR } = require('../src/photos');

const YEAR = Number(today().slice(0, 4));
const FUTURE = `${YEAR + 1}-06-15`;
const PUBLIC_PAGES = ['/', '/verein', '/anlaesse', '/mitglied-werden', '/kontakt', '/datenschutz'];
let origin;
let openEvent;

before(async () => {
  origin = await startSite();
  openEvent = addEvent('Sommerfest', FUTURE, { is_public: 1, signup_open: 1, fee_cents: 1500, public_text: 'Komm ans Sommerfest.', share_with_school: 1 });
  addEvent('Interne Planung', FUTURE);
  addUser('vorstand');
  addUser('quaestor', { position: 'quaestor' });
  addUser('mitglied', { type: 'mitglied' });
  addUser('schule', { type: 'schule' });
});

const visit = () => new Visitor(origin);
const guests = () => db.prepare('SELECT * FROM guests WHERE event_id = ? ORDER BY id').all(openEvent);
const SIGNUP = { first_name: 'Anna', last_name: 'Muster', email: 'anna@example.com', fee_cents: '1500', commit: '1', school_notice: '1' };

test('alle öffentlichen Seiten funktionieren ohne Login', async () => {
  for (const url of [...PUBLIC_PAGES, `/anlaesse/${openEvent}/anmelden`]) assert.equal((await visit().get(url)).status, 200, url);
});

test('«Verein» zeigt drei Fotos, die Unterseite alle, auch auf der Kopie', async () => {
  assert.equal((await visit().get('/verein/fotos')).location, '/verein');
  const add = db.prepare("INSERT INTO site_photos (filename, alt, position) VALUES (?, 'Testfoto', ?)");
  for (let i = 1; i <= 7; i++) {
    add.run(`test-${i}.jpg`, i);
    fs.writeFileSync(path.join(PHOTO_DIR, `test-${i}.jpg`), 'x');
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aag-fotos-'));
  try {
    const count = (text) => new Set(text.match(/test-\d\.jpg/g)).size;
    const verein = (await visit().get('/verein')).text;
    assert.equal(count(verein), 3);
    assert.match(verein, /href="\/verein\/fotos">Alle 7 Fotos ansehen/);
    assert.equal(count((await visit().get('/verein/fotos')).text), 7);
    assert.equal((await visit().get('/verein/fotos.html')).location, '/verein/fotos');
    assert.ok((await exportTo(dir, origin)).includes('verein/fotos.html'));
    assert.match(fs.readFileSync(path.join(dir, 'verein/fotos.html'), 'utf8'), /href="\.\.\/fotos\/test-7\.jpg"/);
  } finally {
    db.exec("DELETE FROM site_photos WHERE filename LIKE 'test-%'");
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('interne Events stehen nicht auf der öffentlichen Website', async () => {
  const { text } = await visit().get('/anlaesse');
  assert.match(text, /Sommerfest/);
  assert.doesNotMatch(text, /Interne Planung/);
});

test('jede Seite hat eine Vorschau zum Teilen mit ganzer Bildadresse', async () => {
  const { text } = await visit().get(`/anlaesse/${openEvent}/anmelden`);
  assert.match(text, /<meta property="og:title" content="Anmeldung Sommerfest">/);
  assert.match(text, /<meta property="og:description" content="Komm ans Sommerfest\.">/);
  assert.ok(text.includes(`<meta property="og:image" content="${origin}/static/logo-512.png">`));
});

test('falsche Adressen zeigen die Fehlerseite der Vereinswebsite', async () => {
  const res = await visit().get('/gibt-es-nicht');
  assert.equal(res.status, 404);
  assert.match(res.text, /Diese Seite gibt es nicht/);
  assert.match(res.text, /class="pub-nav"/);
});

test('Anmeldung zu einem Anlass landet mit zugesagtem Betrag in der Gästeliste', async () => {
  const v = visit();
  await v.get(`/anlaesse/${openEvent}/anmelden`);
  await v.post(`/anlaesse/${openEvent}/anmelden`, SIGNUP);
  await v.post(`/anlaesse/${openEvent}/anmelden`, { ...SIGNUP, first_name: 'Bea', no_school: '1' });
  assert.deepEqual(guests().map((g) => [g.name, g.committed_cents, g.school_ok]), [['Anna Muster', 1500, 1], ['Bea Muster', 1500, 0]]);
});

test('ungültige Anmeldungen werden nicht gespeichert', async () => {
  const before = guests().length;
  const v = visit();
  await v.get(`/anlaesse/${openEvent}/anmelden`);
  for (const wrong of [{ fee_cents: '1000' }, { commit: '' }, { email: 'keine-adresse' }, { last_name: '' }]) {
    assert.equal((await v.post(`/anlaesse/${openEvent}/anmelden`, { ...SIGNUP, ...wrong })).status, 400, JSON.stringify(wrong));
  }
  await v.post(`/anlaesse/${openEvent}/anmelden`, { ...SIGNUP, website: 'spam' });
  assert.equal(guests().length, before);
});

test('nach der Anmeldefrist geht keine Anmeldung mehr', async () => {
  const eid = addEvent('Frist vorbei', FUTURE, { is_public: 1, signup_open: 1, signup_until: `${YEAR - 1}-01-01` });
  const v = visit();
  await v.get('/kontakt');
  await v.post(`/anlaesse/${eid}/anmelden`, { ...SIGNUP, fee_cents: '0' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM guests WHERE event_id = ?').get(eid).n, 0);
});

test('Formulare ohne gültigen Schlüssel werden abgelehnt', async () => {
  const v = visit();
  await v.get('/kontakt');
  const res = await v.post('/kontakt', { _csrf: 'falsch', name: 'A', email: 'a@example.com', message: 'Hallo' });
  assert.equal(res.status, 403);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages').get().n, 0);
});

test('ohne Login führt der Mitgliederbereich zum Login', async () => {
  assert.equal((await visit().get('/mitgliederbereich')).location, '/mitgliederbereich/login');
  for (const url of ['/finanzen', '/events', '/mitglieder', '/admin/benutzer', '/dateien/beleg.pdf']) {
    assert.equal((await visit().get(`/mitgliederbereich${url}`)).location, `/mitgliederbereich/login?weiter=${encodeURIComponent(`/mitgliederbereich${url}`)}`, url);
  }
});

test('jeder Kontotyp sieht nur seine Seiten', async () => {
  const rules = {
    mitglied: { ok: ['', '/finanzen/neu', '/wahlen', '/dokumente'], no: ['/finanzen', '/events', '/mitglieder', '/abstimmungen', '/nachrichten', '/passwoerter', '/admin/benutzer'] },
    schule: { ok: ['/schule'], no: ['/finanzen', '/events', '/mitglieder', '/wahlen', '/dokumente', '/abstimmungen', '/nachrichten', '/passwoerter', '/admin/benutzer'] },
    vorstand: { ok: ['', '/finanzen', '/events', '/mitglieder', '/abstimmungen', '/nachrichten'], no: ['/admin/benutzer', '/finanzen/budgets/neu', '/schule'] },
  };
  for (const [name, { ok, no }] of Object.entries(rules)) {
    const v = await visit().login(name);
    for (const url of ok) assert.equal((await v.get(`/mitgliederbereich${url}`)).status, 200, `${name} darf ${url || '/'}`);
    for (const url of no) assert.equal((await v.get(`/mitgliederbereich${url}`)).status, 403, `${name} darf nicht ${url}`);
  }
});

test('vom Mitgliederbereich führt ein Knopf zur Website, «Meine Anlässe» bleibt für den Vorstand intern', async () => {
  for (const [name, start] of [['vorstand', ''], ['mitglied', ''], ['schule', '/schule']]) {
    const v = await visit().login(name);
    assert.match((await v.get(`/mitgliederbereich${start}`)).text, /class="[^"]*to-website" href="\/"/, name);
    assert.equal((await v.get('/')).status, 200, name);
  }
  assert.match((await (await visit().login('vorstand')).get('/mitgliederbereich')).text, /href="\/mitgliederbereich\/events">Alle Events/);
  assert.match((await (await visit().login('mitglied')).get('/mitgliederbereich')).text, /href="\/anlaesse">Anlässe auf der Website/);
});

test('die Kopie für GitHub Pages enthält keine Links in den Mitgliederbereich und keine Formulare', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aag-kopie-'));
  try {
    const files = await exportTo(dir, origin);
    for (const name of ['index.html', 'verein.html', `anlaesse/${openEvent}-anmelden.html`]) assert.ok(files.includes(name), name);
    for (const name of files.filter((f) => f.endsWith('.html'))) {
      const html = fs.readFileSync(path.join(dir, name), 'utf8');
      assert.doesNotMatch(html, /mitgliederbereich\/|<form|_csrf|127\.0\.0\.1/, name);
      assert.doesNotMatch(html, / (href|src)="\//, `${name}: Links müssen relativ oder vollständig sein`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Adresse der Kopie kommt aus dem Repository, ohne Zugangsdaten', () => {
  const expected = 'https://mubleo05.github.io/Alumni-academic-gateway';
  for (const remote of ['https://github.com/MubLeo05/Alumni-academic-gateway', 'https://github.com/MubLeo05/Alumni-academic-gateway.git',
    'git@github.com:MubLeo05/Alumni-academic-gateway.git', 'https://name:geheim@github.com/MubLeo05/Alumni-academic-gateway.git']) {
    assert.equal(pagesUrl(remote), expected);
  }
  assert.equal(pagesUrl('https://example.com/x/y.git'), '');
});

test('Beträge und Daten werden streng gelesen', () => {
  assert.deepEqual(['80', '12,5', "1'234.50", '0', '-5', '1.234', 'abc'].map(parseAmount), [8000, 1250, 123450, null, null, null, null]);
  assert.deepEqual(['2026-12-28', '2028-02-29', '2026-02-29', '2026-02-31', '2026-13-01', '28.12.2026'].map(isIsoDate), [true, true, false, false, false, false]);
});

test('Abschluss und Tätigkeit des Vorstands stehen auf der Seite «Verein», leere Angaben fehlen', async () => {
  const { id } = db.prepare("SELECT id FROM users WHERE username = 'quaestor'").get();
  const url = '/mitgliederbereich/admin/website/vorstand';
  const fields = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [`${k}_${id}`, v]));
  db.prepare("INSERT INTO settings (key, value) VALUES ('site_show_board', '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run();
  assert.doesNotMatch((await visit().get('/verein')).text, /<dt>(Abschluss|Aktuell)<\/dt>/);

  db.prepare("UPDATE users SET must_change_password = 0, password_hash = (SELECT password_hash FROM users WHERE id = ?) WHERE username = 'test.admin'").run(id);
  const admin = await visit().login('test.admin');
  await admin.post(url, fields({ degree: 'Matura', degree_year: '2021', occupation: 'Studium <Physik>' }));
  const { text } = await visit().get('/verein');
  assert.match(text, /<dt>Abschluss<\/dt><dd>Matura 2021<\/dd>/);
  assert.match(text, /<dt>Aktuell<\/dt><dd>Studium &lt;Physik&gt;<\/dd>/);

  for (const wrong of [{ degree: 'Matura', degree_year: String(YEAR + 1) }, { degree: 'Matura', degree_year: 'abcd' }, { degree: '', degree_year: '2020' }]) await admin.post(url, fields(wrong));
  const member = await visit().login('mitglied');
  assert.equal((await member.post(url, fields({ degree: 'Falsch' }))).status, 403);
  assert.match((await visit().get('/verein')).text, /Matura 2021/);

  await admin.post(url, fields({ degree: 'Matura', degree_year: '', occupation: '' }));
  const after = (await visit().get('/verein')).text;
  assert.match(after, /<dd>Matura<\/dd>/);
  assert.doesNotMatch(after, /<dt>Aktuell<\/dt>/);
});

test('Animationen sind auf allen Seiten eingebunden, auch auf der Kopie für GitHub Pages', async () => {
  const visitor = new Visitor(origin);
  for (const url of ['/', '/kontakt', '/mitgliederbereich/login']) {
    const { text } = await visitor.get(url);
    assert.match(text, /motion\.css/);
    // Vor app.js, weil app.js window.aagMotion braucht
    assert.match(text, /<script src="\/static\/motion\.js[^>]*"><\/script>[\s\S]*app\.js/);
  }
  const { text } = await visitor.request('/kontakt', { headers: { 'X-Static-Site': '1' } });
  assert.match(text, /motion\.js/);
});
