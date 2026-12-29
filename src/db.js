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
PRAGMA busy_timeout = 5000;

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
function getSettingRaw(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
}

function addColumn(table, column, definition) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

// v2: Vorstandsämter. Die frühere Rolle «kassier» wird zum Amt «Quästor».
addColumn('users', 'position', 'TEXT');
db.exec("UPDATE users SET position = COALESCE(position, 'quaestor'), role = 'vorstand' WHERE role = 'kassier'");

// v3: Budgets der Schule, Mitglieder mit Beiträgen, Teilnahmebeiträge an Events
db.exec(`
CREATE TABLE IF NOT EXISTS budgets (
  id           INTEGER PRIMARY KEY,
  title        TEXT NOT NULL,
  scope        TEXT NOT NULL CHECK (scope IN ('event', 'semester')),
  event_id     INTEGER REFERENCES events(id) ON DELETE SET NULL,
  semester     TEXT,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  note         TEXT,
  created_by   INTEGER REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS members (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  email      TEXT,
  note       TEXT,
  active     INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS fee_periods (
  id           INTEGER PRIMARY KEY,
  label        TEXT NOT NULL UNIQUE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS member_payments (
  member_id    INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  period_id    INTEGER NOT NULL REFERENCES fee_periods(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL,
  paid_at      TEXT NOT NULL DEFAULT (datetime('now')),
  recorded_by  INTEGER REFERENCES users(id),
  PRIMARY KEY (member_id, period_id)
);
`);
addColumn('transactions', 'budget_id', 'INTEGER REFERENCES budgets(id) ON DELETE SET NULL');
// Automatisch berechnete Sammelbuchungen, z.B. 'eventfees:3' oder 'memberfees:2'
addColumn('transactions', 'source', 'TEXT');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_tx_source ON transactions(source) WHERE source IS NOT NULL');
addColumn('events', 'fee_cents', 'INTEGER NOT NULL DEFAULT 0');
addColumn('guests', 'paid_cents', 'INTEGER');
addColumn('guests', 'paid_at', 'TEXT');

// v4: Zahlungsart von Ausgaben und Event-Abrechnung
//   paid_by: 'privat' (ausgelegt, wird zurückerstattet), 'verein' (Vereinskonto), 'schule' (Rechnung, Schule zahlt direkt)
//   reimbursed_at bedeutet «erledigt»: bei privat = zurückerstattet, bei schule = von der Schule bezahlt
addColumn('transactions', 'paid_by', 'TEXT');
db.exec(`UPDATE transactions SET paid_by = CASE WHEN reimburse = 1 THEN 'privat' ELSE 'verein' END
         WHERE paid_by IS NULL AND kind = 'ausgabe'`);
addColumn('events', 'closed_at', 'TEXT');
addColumn('events', 'closed_by', 'INTEGER REFERENCES users(id)');
// v7: Wer eine Buchung erfasst hat (kann vom «eingereicht von» abweichen). Für die Regel
// «niemand genehmigt seine eigene Quittung» zählt nur, wer eingereicht (ausgelegt) hat.
addColumn('transactions', 'created_by', 'INTEGER REFERENCES users(id)');
db.exec('UPDATE transactions SET created_by = submitted_by WHERE created_by IS NULL');

// v8: Vereinsmitglieder mit getrenntem Vor- und Nachnamen sowie Telefonnummer.
// «name» bleibt als zusammengesetzter Anzeigename («Vorname Nachname») bestehen.
addColumn('members', 'first_name', 'TEXT');
addColumn('members', 'last_name', 'TEXT');
addColumn('members', 'phone', 'TEXT');
for (const m of db.prepare('SELECT id, name FROM members WHERE first_name IS NULL AND last_name IS NULL').all()) {
  // Bisherige Namen aufteilen: letztes Wort = Nachname, der Rest = Vorname
  const parts = String(m.name || '').trim().split(/\s+/);
  const last = parts.length > 1 ? parts.pop() : '';
  db.prepare('UPDATE members SET first_name = ?, last_name = ? WHERE id = ?').run(parts.join(' '), last, m.id);
}

// v9: Wer zahlt eine private Auslage zurück? 'verein' (Vereinskonto) oder 'schule' (direkt von der Schule).
// Rückerstattungen durch die Schule berühren das Vereinskonto nicht und laufen nicht über die Event-Abrechnung.
addColumn('transactions', 'refund_by', 'TEXT');
db.exec("UPDATE transactions SET refund_by = 'verein' WHERE paid_by = 'privat' AND refund_by IS NULL AND status = 'genehmigt'");
// v11: «Wer zahlt zurück?» legt die genehmigende Person fest – bei noch offenen Quittungen ist es also noch offen.
if (getSettingRaw('migration_refund_by_on_approval') !== '1') {
  db.exec("UPDATE transactions SET refund_by = NULL WHERE paid_by = 'privat' AND status = 'offen'");
  db.prepare("INSERT INTO settings (key, value) VALUES ('migration_refund_by_on_approval', '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run();
}

// v13: Mitgliedstyp: 'ordentlich', 'ausserordentlich' oder 'assoziiert' (Art. 5 der Statuten)
addColumn('members', 'member_type', "TEXT NOT NULL DEFAULT 'ordentlich'");

// v10: Kontotyp. 'vorstand' = volles Vorstandskonto, 'mitglied' = Vereinsmitglied mit stark eingeschränktem
// Zugang (nur eigene Quittungen einreichen und Rückerstattungen sehen/bestätigen).
addColumn('users', 'account_type', "TEXT NOT NULL DEFAULT 'vorstand'");

// v12: Öffentliche Vereinswebsite. Events können öffentlich angezeigt werden (mit eigenem Text),
// Interessierte können sich über «Mitglied werden» anmelden.
addColumn('events', 'is_public', 'INTEGER NOT NULL DEFAULT 0');
addColumn('events', 'public_text', 'TEXT');
db.exec(`
CREATE TABLE IF NOT EXISTS applications (
  id          INTEGER PRIMARY KEY,
  first_name  TEXT NOT NULL,
  last_name   TEXT NOT NULL,
  email       TEXT NOT NULL,
  phone       TEXT,
  background  TEXT,
  message     TEXT,
  status      TEXT NOT NULL DEFAULT 'neu' CHECK (status IN ('neu', 'uebernommen', 'abgelehnt')),
  handled_by  INTEGER REFERENCES users(id),
  handled_at  TEXT,
  member_id   INTEGER REFERENCES members(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// Freigabe der Abrechnung: Präsidium (Präsidentin/Vize) und Quästor
addColumn('events', 'approved_praes_by', 'INTEGER REFERENCES users(id)');
addColumn('events', 'approved_praes_at', 'TEXT');
addColumn('events', 'approved_quaestor_by', 'INTEGER REFERENCES users(id)');
addColumn('events', 'approved_quaestor_at', 'TEXT');

// v14: Verbindliche Anmeldung über die öffentliche Website. signup_open: Anmeldung eingeschaltet.
// committed_at/committed_cents: wann die Person zugesagt hat und welchen Betrag sie dabei akzeptiert hat.
addColumn('events', 'signup_open', 'INTEGER NOT NULL DEFAULT 0');
addColumn('guests', 'committed_at', 'TEXT');
addColumn('guests', 'committed_cents', 'INTEGER');

// v15: Zusatzfragen bei der Event-Anmeldung. options: Antworten zur Auswahl, eine pro Zeile (NULL = freier Text)
db.exec(`
CREATE TABLE IF NOT EXISTS event_questions (
  id       INTEGER PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  label    TEXT NOT NULL,
  options  TEXT,
  required INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_questions_event ON event_questions(event_id);
CREATE TABLE IF NOT EXISTS guest_answers (
  guest_id    INTEGER NOT NULL REFERENCES guests(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES event_questions(id) ON DELETE CASCADE,
  answer      TEXT NOT NULL,
  PRIMARY KEY (guest_id, question_id)
);
`);

// v16: Anmeldefrist (letzter Tag, an dem man sich anmelden kann; NULL = bis zum Tag des Events)
addColumn('events', 'signup_until', 'TEXT');

// v17: Fotos der öffentlichen Website (Dateien in data/fotos)
db.exec(`
CREATE TABLE IF NOT EXISTS site_photos (
  id       INTEGER PRIMARY KEY,
  filename TEXT NOT NULL UNIQUE,
  alt      TEXT NOT NULL DEFAULT '',
  is_hero  INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0
);
`);

// v18: Rückblick auf vergangene Events (Beitrag mit Text und Fotos auf der öffentlichen Website)
addColumn('events', 'recap_text', 'TEXT');
addColumn('events', 'recap_published', 'INTEGER NOT NULL DEFAULT 0');
addColumn('site_photos', 'event_id', 'INTEGER REFERENCES events(id) ON DELETE CASCADE');
addColumn('site_photos', 'uploaded_by', 'INTEGER REFERENCES users(id)');

// v19: Titelbild für die Ankündigung eines Events (höchstens eines pro Event)
addColumn('site_photos', 'is_teaser', 'INTEGER NOT NULL DEFAULT 0');

// v20: Nachrichten aus dem Kontaktformular der öffentlichen Website
db.exec(`
CREATE TABLE IF NOT EXISTS messages (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  email      TEXT NOT NULL,
  subject    TEXT,
  message    TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  done_at    TEXT,
  done_by    INTEGER REFERENCES users(id)
);
`);

// v24: Antworten auf Nachrichten, verschickt über das Vereinspostfach (siehe src/mail.js)
//   status: 'sendet' (läuft gerade), 'gesendet' oder 'unklar' (Verbindung beim Versand abgebrochen)
//   mail_id: Kennung der E-Mail (Message-ID), auf die sich spätere Antworten beziehen
//   token: aus dem Formular, verhindert doppeltes Verschicken
db.exec(`
CREATE TABLE IF NOT EXISTS message_replies (
  id         INTEGER PRIMARY KEY,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  token      TEXT NOT NULL UNIQUE,
  mail_id    TEXT UNIQUE,
  subject    TEXT NOT NULL,
  body       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'sendet' CHECK (status IN ('sendet', 'gesendet', 'unklar')),
  sent_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_replies_message ON message_replies(message_id);

-- Was die Personen zurückschreiben, aus dem Vereinspostfach geholt (siehe src/inbox.js)
CREATE TABLE IF NOT EXISTS message_incoming (
  id          INTEGER PRIMARY KEY,
  message_id  INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  mail_id     TEXT NOT NULL UNIQUE,
  from_name   TEXT,
  from_email  TEXT NOT NULL,
  body        TEXT NOT NULL,
  attachments INTEGER NOT NULL DEFAULT 0,
  auto        INTEGER NOT NULL DEFAULT 0,
  received_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_incoming_message ON message_incoming(message_id);
`);

// v21: Vorgaben aus den Statuten
//   applications.is_minor: unter 18 – die Aufnahme braucht die Zustimmung der gesetzlichen Vertretung (Art. 7 Abs. 5)
//   events.share_with_school: Teilnehmerliste soll an die Schule gehen (Art. 34 Abs. 4)
//   guests.school_ok: 1 = informiert und nicht widersprochen, 0 = widersprochen, NULL = nicht informiert
addColumn('applications', 'is_minor', 'INTEGER');
addColumn('events', 'share_with_school', 'INTEGER NOT NULL DEFAULT 0');
addColumn('guests', 'school_ok', 'INTEGER');

// v22: Anmeldungen gehören zu Mitgliedern (siehe src/identity.js)
addColumn('users', 'member_id', 'INTEGER REFERENCES members(id) ON DELETE SET NULL');
addColumn('guests', 'user_id', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
addColumn('guests', 'match_denied', 'INTEGER NOT NULL DEFAULT 0');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_member ON users(member_id) WHERE member_id IS NOT NULL');
// Bestehende Konten einmalig über den Namen verknüpfen (danach nur noch der Admin, weil Anzeigenamen änderbar sind)
if (getSettingRaw('migration_link_users') !== '1') {
  db.exec(`UPDATE users SET member_id = (SELECT m.id FROM members m WHERE m.name = users.display_name COLLATE NOCASE)
    WHERE member_id IS NULL AND (SELECT COUNT(*) FROM members m WHERE m.name = users.display_name COLLATE NOCASE) = 1
      AND (SELECT COUNT(*) FROM users u WHERE u.display_name = users.display_name COLLATE NOCASE) = 1`);
  db.prepare("INSERT INTO settings (key, value) VALUES ('migration_link_users', '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run();
}

// v23: Eintrittsdatum (Statuten Art. 7 Abs. 6) – nötig für das Stimmrecht. Aus der importierten Notiz übernehmen.
addColumn('members', 'joined_at', 'TEXT');
if (getSettingRaw('migration_joined_at') !== '1') {
  for (const m of db.prepare('SELECT id, note, created_at FROM members WHERE joined_at IS NULL').all()) {
    const d = /Beitritt (\d\d)\.(\d\d)\.(\d{4})/.exec(m.note || '');
    db.prepare('UPDATE members SET joined_at = ? WHERE id = ?').run(d ? `${d[3]}-${d[2]}-${d[1]}` : m.created_at.slice(0, 10), m.id);
  }
  db.prepare("INSERT INTO settings (key, value) VALUES ('migration_joined_at', '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run();
}
// Wahlen und Abstimmungen der Mitglieder (siehe src/elections.js). Stimmen und Namen sind bewusst nicht verbunden.
db.exec(`
CREATE TABLE IF NOT EXISTS member_votes (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, office TEXT, mode TEXT NOT NULL, title TEXT NOT NULL, body TEXT,
  seats INTEGER NOT NULL DEFAULT 1, majority TEXT NOT NULL DEFAULT 'einfach', round INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'entwurf', cand_until TEXT, ends_on TEXT, opened_at TEXT, closed_at TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS vote_candidates (
  id INTEGER PRIMARY KEY, vote_id INTEGER NOT NULL REFERENCES member_votes(id) ON DELETE CASCADE,
  member_id INTEGER, name TEXT NOT NULL, statement TEXT, UNIQUE (vote_id, member_id)
);
CREATE TABLE IF NOT EXISTS vote_voters (
  vote_id INTEGER NOT NULL REFERENCES member_votes(id) ON DELETE CASCADE, member_id INTEGER NOT NULL,
  voted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (vote_id, member_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS vote_ballots (
  id TEXT PRIMARY KEY, vote_id INTEGER NOT NULL REFERENCES member_votes(id) ON DELETE CASCADE, choice TEXT NOT NULL
) WITHOUT ROWID;
`);

// v5: Dateiablage pro Event (Flyer, Präsentationen, Fotos …)
db.exec(`
CREATE TABLE IF NOT EXISTS event_files (
  id            INTEGER PRIMARY KEY,
  event_id      INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  filename      TEXT NOT NULL,
  original_name TEXT NOT NULL,
  size_bytes    INTEGER NOT NULL,
  uploaded_by   INTEGER REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- v6: Passwort-Speicher für gemeinsame Konten (Instagram usw.). Passwörter sind verschlüsselt (AES-256-GCM).
CREATE TABLE IF NOT EXISTS vault_entries (
  id          INTEGER PRIMARY KEY,
  service     TEXT NOT NULL,
  url         TEXT,
  username    TEXT,
  secret_enc  TEXT NOT NULL,
  note_enc    TEXT,
  updated_by  INTEGER REFERENCES users(id),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS vault_log (
  id        INTEGER PRIMARY KEY,
  entry_id  INTEGER,
  service   TEXT,
  user_id   INTEGER REFERENCES users(id),
  action    TEXT NOT NULL,
  at        TEXT NOT NULL DEFAULT (datetime('now'))
);
`);
db.exec(`
CREATE TABLE IF NOT EXISTS event_settlements (
  event_id     INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  amount_cents INTEGER NOT NULL,
  paid_out_at  TEXT,
  paid_out_by  INTEGER REFERENCES users(id),
  confirmed_at TEXT,
  PRIMARY KEY (event_id, user_id)
);
`);

// v25: Elektronische Unterschriften unter der Schlussabrechnung (siehe src/signatures.js)
db.exec(`
CREATE TABLE IF NOT EXISTS statement_signatures (
  event_id    INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  name        TEXT NOT NULL,
  office      TEXT NOT NULL,
  drawing     TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  signed_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (event_id, user_id)
);
`);

// Vereinsdokumente für alle Mitglieder: Statuten (Art. 34 ff.) und Protokolle der Vereinsversammlung
db.exec(`
CREATE TABLE IF NOT EXISTS documents (
  id            INTEGER PRIMARY KEY,
  category      TEXT NOT NULL CHECK (category IN ('statuten', 'protokoll')),
  title         TEXT NOT NULL,
  doc_date      TEXT,
  filename      TEXT NOT NULL,
  original_name TEXT NOT NULL,
  size_bytes    INTEGER NOT NULL,
  uploaded_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// v26: Name für alles, was mit Geld und Freigaben zu tun hat: aus der Mitgliederliste, denn den Anzeigenamen kann jede Person selbst ändern
db.exec(`
DROP VIEW IF EXISTS person_names;
CREATE VIEW person_names AS
  SELECT u.id, COALESCE(m.name, u.display_name) AS display_name FROM users u LEFT JOIN members m ON m.id = u.member_id;
`);

// v26: Wer zuletzt Betrag, Beleg, Person oder Zahlungsart einer Quittung geändert hat, darf sie nicht genehmigen
addColumn('transactions', 'edited_by', 'INTEGER REFERENCES users(id)');

// v26: Eine Freigabe gilt nur für den Stand, der freigegeben wurde. Ändert sich danach etwas, das in der Abrechnung steht,
// verfallen beide Freigaben – egal, über welche Seite die Änderung kommt. Rückzahlungen (reimbursed_at) zählen nicht dazu.
addColumn('events', 'approvals_reset_at', 'TEXT');
const resetApprovals = (id) => `UPDATE events SET approved_praes_by = NULL, approved_praes_at = NULL,
    approved_quaestor_by = NULL, approved_quaestor_at = NULL, approvals_reset_at = datetime('now')
  WHERE id IN (${id}) AND (approved_praes_at IS NOT NULL OR approved_quaestor_at IS NOT NULL);`;
const changedAny = (cols) => cols.map((c) => `OLD.${c} IS NOT NEW.${c}`).join(' OR ');
const TX_COLS = ['kind', 'amount_cents', 'date', 'description', 'event_id', 'status', 'paid_by', 'submitted_by', 'receipt_file'];
const BUDGET_COLS = ['title', 'amount_cents', 'event_id'];
const EVENT_COLS = ['name', 'date', 'location'];
db.exec(`
DROP TRIGGER IF EXISTS approvals_tx_insert;
CREATE TRIGGER approvals_tx_insert AFTER INSERT ON transactions WHEN NEW.status = 'genehmigt' BEGIN ${resetApprovals('NEW.event_id')} END;
DROP TRIGGER IF EXISTS approvals_tx_update;
CREATE TRIGGER approvals_tx_update AFTER UPDATE ON transactions
  WHEN (OLD.status = 'genehmigt' OR NEW.status = 'genehmigt') AND (${changedAny(TX_COLS)}
    OR (NEW.kind = 'einnahme' AND OLD.budget_id IS NOT NEW.budget_id)) BEGIN ${resetApprovals('OLD.event_id, NEW.event_id')} END;
DROP TRIGGER IF EXISTS approvals_tx_delete;
CREATE TRIGGER approvals_tx_delete AFTER DELETE ON transactions WHEN OLD.status = 'genehmigt' BEGIN ${resetApprovals('OLD.event_id')} END;
DROP TRIGGER IF EXISTS approvals_budget_insert;
CREATE TRIGGER approvals_budget_insert AFTER INSERT ON budgets BEGIN ${resetApprovals('NEW.event_id')} END;
DROP TRIGGER IF EXISTS approvals_budget_update;
CREATE TRIGGER approvals_budget_update AFTER UPDATE ON budgets WHEN ${changedAny(BUDGET_COLS)} BEGIN ${resetApprovals('OLD.event_id, NEW.event_id')} END;
DROP TRIGGER IF EXISTS approvals_budget_delete;
CREATE TRIGGER approvals_budget_delete AFTER DELETE ON budgets BEGIN ${resetApprovals('OLD.event_id')} END;
DROP TRIGGER IF EXISTS approvals_event_update;
CREATE TRIGGER approvals_event_update AFTER UPDATE ON events WHEN ${changedAny(EVENT_COLS)} BEGIN ${resetApprovals('NEW.id')} END;
`);

function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function setSetting(key, value) {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value));
}

// v27: Porträt für die Vorstandsliste der öffentlichen Website (Datei in data/fotos)
addColumn('users', 'photo', 'TEXT');
// v28: Gewählter Ausschnitt. photo ist das zugeschnittene, öffentliche Bild, photo_original das ganze Foto (nur intern),
// photo_crop der Ausschnitt als «links oben Seitenlänge» (Anteile von Breite, Höhe und kürzerer Seite).
addColumn('users', 'photo_original', 'TEXT');
addColumn('users', 'photo_crop', 'TEXT');
// v29: Angaben zur Person für die Vorstandsliste der öffentlichen Website, alle freiwillig
addColumn('users', 'degree', 'TEXT');
addColumn('users', 'degree_year', 'INTEGER');
addColumn('users', 'occupation', 'TEXT');

// v30: Zweiter Schritt beim Login (siehe src/totp.js) und «Passwort vergessen» (siehe src/password-reset.js)
addColumn('users', 'totp_secret_enc', 'TEXT');
addColumn('users', 'totp_last', 'INTEGER NOT NULL DEFAULT 0');
db.exec(`
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires    INTEGER NOT NULL
);
`);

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
