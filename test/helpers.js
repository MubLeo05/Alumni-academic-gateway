'use strict';
// Startet die Website mit leeren Testdaten in einem temporären Ordner. Die echten Daten in data/ werden nie berührt.
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aag-test-'));
process.env.DATA_DIR = DATA_DIR;
process.env.ADMIN_USERNAME = 'test.admin';
process.env.ADMIN_PASSWORD = 'nur-fuer-tests';
process.on('exit', () => {
  // Unter Windows kann die Datenbank noch gesperrt sein: Dann bleibt der Ordner im temporären Verzeichnis liegen
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* nicht schlimm */ }
});

const bcrypt = require('bcryptjs');
const { db } = require('../src/db');

const PASSWORD = 'nur-fuer-tests';
const HASH = bcrypt.hashSync(PASSWORD, 4); // tiefe Stufe, damit die Tests schnell sind

const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

/** Startet die Website und liefert ihre Adresse. */
async function startSite() {
  process.env.PORT = String(await freePort());
  console.log = () => {};
  require('../src/server');
  const origin = `http://127.0.0.1:${process.env.PORT}`;
  for (let i = 0; i < 100; i++) {
    try { await fetch(`${origin}/static/style.css`); return origin; } catch { await new Promise((r) => { setTimeout(r, 50); }); }
  }
  throw new Error('Die Website ist nicht gestartet.');
}

function addUser(username, { position = null, type = 'vorstand', role = 'vorstand', memberId = null } = {}) {
  return Number(db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, position, account_type, member_id, must_change_password)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0)`
  ).run(username, `Test ${username}`, HASH, role, position, type, memberId).lastInsertRowid);
}

const addEvent = (name, date = '2026-01-15', extra = {}) => {
  const e = { name, date, ...extra };
  const cols = Object.keys(e);
  return Number(db.prepare(`INSERT INTO events (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...Object.values(e)).lastInsertRowid);
};

/** Ein Browser ohne Fenster: merkt sich das Cookie und schickt bei Formularen den CSRF-Schlüssel mit. */
class Visitor {
  constructor(origin) { this.origin = origin; this.cookie = ''; this.csrf = ''; }

  async request(url, options = {}) {
    const res = await fetch(this.origin + url, { redirect: 'manual', ...options, headers: { ...(this.cookie && { Cookie: this.cookie }), ...options.headers } });
    const set = res.headers.getSetCookie()[0];
    if (set) this.cookie = set.split(';')[0];
    const text = await res.text();
    const token = /name="_csrf" value="([^"]+)"/.exec(text);
    if (token) this.csrf = token[1];
    return { status: res.status, location: res.headers.get('location'), text };
  }

  get(url) { return this.request(url); }

  /** Schickt ein Formular ab, jedes Mal wie von einer neu geöffneten Seite (_page), sonst gälte ein gleiches als Doppelklick. */
  post(url, fields = {}) {
    this.pages = (this.pages || 0) + 1;
    return this.request(url, { method: 'POST', body: new URLSearchParams({ _csrf: this.csrf, _page: this.pages, ...fields }) });
  }

  /** Klickt mehrmals auf denselben Knopf, ohne auf die Antwort zu warten. */
  postTimes(times, url, fields = {}) {
    const body = String(new URLSearchParams({ _csrf: this.csrf, ...fields }));
    const cookie = this.cookie;
    return Promise.all(Array.from({ length: times }, () => this.request(url, { method: 'POST', body, headers: { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' } })));
  }

  async login(username) {
    await this.get('/mitgliederbereich/login');
    const res = await this.post('/mitgliederbereich/login', { username, password: PASSWORD });
    if (res.status !== 302) throw new Error(`Login von ${username} hat nicht geklappt (${res.status})`);
    await this.get('/mitgliederbereich/konto'); // neue Sitzung, neuer CSRF-Schlüssel
    return this;
  }
}

// Eine gültige Unterschrift für die Freigabe
const DRAWING = '10,20 60,80 120,30 180,90 240,40 300,100';

module.exports = { db, startSite, addUser, addEvent, Visitor, DRAWING };
