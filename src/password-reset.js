'use strict';
// «Passwort vergessen»: Link per E-Mail, eine Stunde und nur einmal gültig. In der Datenbank liegt nur der Abdruck des Schlüssels.
// Braucht PUBLIC_URL (die Adresse im Link darf nie aus der Anfrage kommen) und ein eingerichtetes Vereinspostfach.
const crypto = require('node:crypto');
const { db, tx } = require('./db');
const { PUBLIC_URL, ONLINE } = require('./online');
const { mailReady, isEmail, sendMail, newMailId } = require('./mail');
const { isLocked, countAttempt } = require('./attempts');

const HOURS = 1;
const hashOf = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const resetReady = () => ONLINE && mailReady();

/** Benutzername oder E-Mail. Mehrere Konten mit derselben E-Mail: keines, dann hilft der Admin. */
function findAccount(name) {
  const list = db.prepare('SELECT id, display_name, username, email FROM users WHERE active = 1 AND (username = ? OR (email = ? COLLATE NOCASE))').all(name, name);
  return list.length === 1 && isEmail(list[0].email) ? list[0] : null;
}

function createToken(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  tx(() => {
    db.prepare('DELETE FROM password_resets WHERE user_id = ? OR expires < ?').run(userId, Date.now());
    db.prepare('INSERT INTO password_resets (token_hash, user_id, expires) VALUES (?, ?, ?)').run(hashOf(token), userId, Date.now() + HOURS * 3600 * 1000);
  });
  return token;
}

/** Schickt den Link, falls es das Konto gibt. Verrät dem Aufrufer nicht, ob es eines gibt. */
async function requestReset(name) {
  const user = findAccount(name);
  if (!user || isLocked(`reset|${user.id}`, 3)) return;
  countAttempt(`reset|${user.id}`);
  const link = `${PUBLIC_URL}/mitgliederbereich/passwort-neu?schluessel=${createToken(user.id)}`;
  await sendMail({
    to: user.email, subject: 'Neues Passwort für den Mitgliederbereich', mailId: newMailId(),
    text: `Hallo ${user.display_name}\n\nFür dein Konto «${user.username}» wurde ein neues Passwort verlangt. Mit diesem Link kannst du es setzen. Er gilt eine Stunde und nur einmal:\n\n${link}\n\nWarst du das nicht, kannst du diese E-Mail ignorieren. Dein Passwort bleibt dann gleich.\n`,
  });
}

const accountForToken = (token) => db.prepare(
  'SELECT u.id, u.username, u.display_name FROM password_resets r JOIN users u ON u.id = r.user_id WHERE r.token_hash = ? AND r.expires >= ? AND u.active = 1'
).get(hashOf(token), Date.now()) || null;

/** Löst den Schlüssel ein. Liefert true, wenn er noch gültig war. */
const consumeToken = (token) => db.prepare('DELETE FROM password_resets WHERE token_hash = ? AND expires >= ?').run(hashOf(token), Date.now()).changes === 1;

module.exports = { resetReady, requestReset, createToken, accountForToken, consumeToken };
