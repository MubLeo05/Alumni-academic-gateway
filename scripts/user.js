'use strict';
// Kommandozeilen-Hilfe für den Notfall (z.B. Admin-Passwort vergessen).
//   npm run user -- reset-password <benutzername>
//   npm run user -- create-admin <benutzername> "<Name>"
//   npm run user -- code-app-aus <benutzername>   (Handy verloren)
//   npm run user -- list
const bcrypt = require('bcryptjs');
const { db } = require('../src/db');
const { endSessions } = require('../src/session-store');
const { randomPassword } = require('../src/helpers');
const { POSITIONS, positionsOf, positionsValue } = require('../src/permissions');

const [cmd, username, displayName] = process.argv.slice(2);

function usage() {
  console.log('Verwendung:');
  console.log('  npm run user -- list');
  console.log('  npm run user -- reset-password <benutzername>');
  console.log('  npm run user -- code-app-aus <benutzername>');
  console.log('  npm run user -- create-admin <benutzername> "<Name>"');
  console.log('  npm run user -- set-positions <benutzername> <amt1,amt2>   Ämter: ' + Object.keys(POSITIONS).join(', '));
  process.exit(1);
}

if (cmd === 'list') {
  for (const u of db.prepare('SELECT username, display_name, role, position, active FROM users ORDER BY username').all()) {
    console.log(`${u.username.padEnd(24)} ${(u.role === 'admin' ? 'Admin' : '').padEnd(6)} ${(positionsOf(u).map((p) => POSITIONS[p]).join(', ') || '–').padEnd(40)} ${u.active ? 'aktiv     ' : 'deaktiviert'} ${u.display_name}`);
  }
} else if (cmd === 'reset-password' && username) {
  const u = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (!u) { console.error(`Benutzer «${username}» nicht gefunden.`); process.exit(1); }
  const pw = randomPassword();
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, active = 1 WHERE id = ?').run(bcrypt.hashSync(pw, 12), u.id);
  endSessions(u.id); // alte Logins beenden
  console.log(`Neues Startpasswort für ${username}: ${pw}`);
} else if (cmd === 'code-app-aus' && username) {
  const done = db.prepare('UPDATE users SET totp_secret_enc = NULL, totp_last = 0 WHERE username = ?').run(username).changes;
  console.log(done ? `${username} meldet sich wieder nur mit dem Passwort an.` : `Benutzer «${username}» nicht gefunden.`);
} else if (cmd === 'set-positions' && username) {
  // z.B.: npm run user -- set-positions l.muttersbach vizepraesident,event
  const keys = String(displayName || '').split(',').map((k) => k.trim()).filter(Boolean);
  const bad = keys.filter((k) => !POSITIONS[k]);
  if (bad.length) { console.error(`Unbekannte Ämter: ${bad.join(', ')}. Möglich: ${Object.keys(POSITIONS).join(', ')}`); process.exit(1); }
  const u = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (!u) { console.error(`Benutzer «${username}» nicht gefunden.`); process.exit(1); }
  const taken = db.prepare('SELECT display_name, position FROM users WHERE active = 1 AND id != ?').all(u.id)
    .flatMap((o) => positionsOf(o).filter((k) => keys.includes(k)).map((k) => `${POSITIONS[k]} (${o.display_name})`));
  if (taken.length) { console.error(`Schon vergeben: ${taken.join(', ')}`); process.exit(1); }
  db.prepare('UPDATE users SET position = ? WHERE id = ?').run(positionsValue(keys), u.id);
  console.log(`${username}: ${keys.map((k) => POSITIONS[k]).join(', ') || 'kein Amt'}`);
} else if (cmd === 'create-admin' && username) {
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) { console.error('Benutzername existiert bereits.'); process.exit(1); }
  const pw = randomPassword();
  db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, 'admin')")
    .run(username, displayName || username, bcrypt.hashSync(pw, 12));
  console.log(`Admin «${username}» erstellt. Startpasswort: ${pw}`);
} else {
  usage();
}
