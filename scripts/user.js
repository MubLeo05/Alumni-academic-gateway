'use strict';
// Kommandozeilen-Hilfe für den Notfall (z.B. Admin-Passwort vergessen).
//   npm run user -- reset-password <benutzername>
//   npm run user -- create-admin <benutzername> "<Name>"
//   npm run user -- list
const bcrypt = require('bcryptjs');
const { db } = require('../src/db');
const { randomPassword } = require('../src/helpers');
const { POSITIONS } = require('../src/permissions');

const [cmd, username, displayName] = process.argv.slice(2);

function usage() {
  console.log('Verwendung:');
  console.log('  npm run user -- list');
  console.log('  npm run user -- reset-password <benutzername>');
  console.log('  npm run user -- create-admin <benutzername> "<Name>"');
  process.exit(1);
}

if (cmd === 'list') {
  for (const u of db.prepare('SELECT username, display_name, role, position, active FROM users ORDER BY username').all()) {
    console.log(`${u.username.padEnd(24)} ${(u.role === 'admin' ? 'Admin' : '').padEnd(6)} ${(POSITIONS[u.position] || '–').padEnd(27)} ${u.active ? 'aktiv     ' : 'deaktiviert'} ${u.display_name}`);
  }
} else if (cmd === 'reset-password' && username) {
  const u = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (!u) { console.error(`Benutzer «${username}» nicht gefunden.`); process.exit(1); }
  const pw = randomPassword();
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, active = 1 WHERE id = ?').run(bcrypt.hashSync(pw, 12), u.id);
  console.log(`Neues Startpasswort für ${username}: ${pw}`);
} else if (cmd === 'create-admin' && username) {
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) { console.error('Benutzername existiert bereits.'); process.exit(1); }
  const pw = randomPassword();
  db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, 'admin')")
    .run(username, displayName || username, bcrypt.hashSync(pw, 12));
  console.log(`Admin «${username}» erstellt. Startpasswort: ${pw}`);
} else {
  usage();
}
