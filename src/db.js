'use strict';
// Datenbank: SQLite über das in Node eingebaute Modul node:sqlite (keine native Kompilierung nötig).
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'gateway.db'));

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  sid     TEXT PRIMARY KEY,
  sess    TEXT NOT NULL,
  expires INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id                   INTEGER PRIMARY KEY,
  username             TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name         TEXT NOT NULL,
  email                TEXT,
  password_hash        TEXT NOT NULL,
  role                 TEXT NOT NULL DEFAULT 'vorstand' CHECK (role IN ('admin', 'kassier', 'vorstand')),
  position             TEXT,
  active               INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 1,
  created_at           TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at        TEXT
);

CREATE TABLE IF NOT EXISTS events (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  date        TEXT NOT NULL,
  location    TEXT,
  description TEXT,
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS guests (
  id            INTEGER PRIMARY KEY,
  event_id      INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  email         TEXT,
  note          TEXT,
  checked_in_at TEXT,
  checked_in_by INTEGER REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_guests_event ON guests(event_id);

CREATE TABLE IF NOT EXISTS polls (
  id              INTEGER PRIMARY KEY,
  title           TEXT NOT NULL,
  description     TEXT,
  event_id        INTEGER REFERENCES events(id) ON DELETE SET NULL,
  attachment      TEXT,
  attachment_name TEXT,
  anonymous       INTEGER NOT NULL DEFAULT 0,
  closed_at       TEXT,
  created_by      INTEGER REFERENCES users(id),
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS votes (
  poll_id  INTEGER NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  user_id  INTEGER NOT NULL REFERENCES users(id),
  choice   TEXT NOT NULL CHECK (choice IN ('ja', 'nein', 'enthaltung')),
  voted_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (poll_id, user_id)
);

CREATE TABLE IF NOT EXISTS transactions (
  id             INTEGER PRIMARY KEY,
  kind           TEXT NOT NULL CHECK (kind IN ('einnahme', 'ausgabe')),
  amount_cents   INTEGER NOT NULL CHECK (amount_cents > 0),
  date           TEXT NOT NULL,
  description    TEXT NOT NULL,
  category       TEXT,
  event_id       INTEGER REFERENCES events(id) ON DELETE SET NULL,
  receipt_file   TEXT,
  receipt_name   TEXT,
  status         TEXT NOT NULL DEFAULT 'offen' CHECK (status IN ('offen', 'genehmigt', 'abgelehnt')),
  reimburse      INTEGER NOT NULL DEFAULT 0,
  reimbursed_at  TEXT,
  review_comment TEXT,
  submitted_by   INTEGER REFERENCES users(id),
  reviewed_by    INTEGER REFERENCES users(id),
  reviewed_at    TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tx_date ON transactions(date);
`);

// ---------- Migrationen für bestehende Datenbanken ----------
// v2: Vorstandsämter. Die frühere Rolle «kassier» wird zum Amt «Quästor».
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'position')) {
  db.exec('ALTER TABLE users ADD COLUMN position TEXT');
}
db.exec("UPDATE users SET position = COALESCE(position, 'quaestor'), role = 'vorstand' WHERE role = 'kassier'");

function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function setSetting(key, value) {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value));
}

/** Führt fn in einer Transaktion aus. */
function tx(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = { db, getSetting, setSetting, tx, DATA_DIR, UPLOAD_DIR };
