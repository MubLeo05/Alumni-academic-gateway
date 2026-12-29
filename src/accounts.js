'use strict';
// Konten endgültig löschen
const crypto = require('node:crypto');
const { db, tx } = require('./db');
const { deletePortrait } = require('./photos');
const { endSessions } = require('./session-store');

/**
 * Löscht ein Konto. Steht die Person in Buchungen, Abrechnungen oder Beschlüssen, bleibt nur ihr Name,
 * alles andere (Login, E-Mail, Foto, Angaben) verschwindet. Liefert { complete }.
 */
function deleteAccount(u) {
  if (u.photo) deletePortrait(u);
  endSessions(u.id);
  try {
    tx(() => db.prepare('DELETE FROM users WHERE id = ?').run(u.id));
    return { complete: true };
  } catch (err) {
    if (!/FOREIGN KEY/i.test(err.message)) throw err;
  }
  // «!» ist kein gültiger Passwort-Abdruck: Damit kann sich niemand anmelden
  db.prepare(
    `UPDATE users SET username = ?, email = NULL, password_hash = '!', role = 'vorstand', position = NULL, active = 0,
       degree = NULL, degree_year = NULL, occupation = NULL, totp_secret_enc = NULL WHERE id = ?`
  ).run(`geloescht-${u.id}-${crypto.randomBytes(3).toString('hex')}`, u.id);
  return { complete: false };
}

module.exports = { deleteAccount };
