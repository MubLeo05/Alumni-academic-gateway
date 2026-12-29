'use strict';
// Was vor dem Onlinegang noch offen ist. Liest nur, ändert keine Einträge.   npm run online-check
const fs = require('node:fs');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const { db, DATA_DIR } = require('../src/db');
const { ONLINE, PUBLIC_URL } = require('../src/online');
const { siteContent } = require('../src/site');
const { isTestPhase } = require('../src/testphase');
const { mailReady } = require('../src/mail');
const { backupState } = require('../src/backup');
const { guessesFor } = require('../src/password-rules');

const count = (sql) => db.prepare(sql).get().n;
const site = siteContent();
const users = db.prepare('SELECT username, display_name, password_hash FROM users WHERE active = 1').all();
console.log('Prüfe auch die Passwörter, das kann ein paar Minuten dauern …');
const weak = users.filter((u) => guessesFor(u).some((p) => bcrypt.compareSync(p, u.password_hash)));
const lists = fs.readdirSync(DATA_DIR).filter((f) => /^startpasswoerter/i.test(f));
const left = count("SELECT COUNT(*) AS n FROM users u JOIN members m ON m.id = u.member_id WHERE u.active = 1 AND m.active = 0");
const backups = backupState();

const checks = [
  [ONLINE, 'Adresse im Internet', ONLINE ? PUBLIC_URL : 'PUBLIC_URL ist nicht gesetzt'],
  [!isTestPhase(), 'Testphase beendet', 'läuft noch, beenden unter Admin, Einstellungen'],
  [!lists.length, 'Keine Listen mit Startpasswörtern', `noch da: ${lists.join(', ')}`],
  [!weak.length, 'Keine leicht zu erratenden Passwörter', `betrifft: ${weak.map((u) => u.username).join(', ')}`],
  [!left, 'Keine Logins von ausgetretenen Mitgliedern', `${left} noch aktiv`],
  [!!backups.last, 'Datensicherung', backups.last ? `letzte: ${backups.last} in ${backups.dir}` : 'noch keine, npm run backup'],
  [!!process.env.BACKUP_DIR, 'Sicherung an einem zweiten Ort', 'BACKUP_DIR ist nicht gesetzt, die Sicherung liegt neben den Daten'],
  [mailReady(), 'E-Mail-Postfach', 'nicht eingerichtet, «Passwort vergessen» geht dann nicht'],
  [!!site.contact_email, 'Kontakt-E-Mail', 'fehlt'],
  [!!site.contact_address, 'Postadresse', 'fehlt (Impressum, Datenschutz)'],
  [!!site.hosting_text, 'Hosting-Anbieter im Datenschutztext', 'fehlt'],
];
for (const [ok, name, detail] of checks) console.log(`${ok ? '✓' : '✗'} ${name}${ok && !/^(https|letzte)/.test(detail) ? '' : `: ${detail}`}`);
console.log(`\nSelbst anschauen, ob noch Testdaten dabei sind: ${count('SELECT COUNT(*) AS n FROM events')} Events, ${count('SELECT COUNT(*) AS n FROM polls')} Abstimmungen, ${count('SELECT COUNT(*) AS n FROM member_votes')} Wahlen, ${count('SELECT COUNT(*) AS n FROM messages')} Nachrichten.`);
process.exitCode = checks.every(([ok]) => ok) ? 0 : 1;
