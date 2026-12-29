'use strict';
// Welche Passwörter erlaubt sind, und die Prüfung des eigenen Passworts bei heiklen Schritten.
const { db } = require('./db');
const { checkPassword, isBusy } = require('./passwords');
const { isLocked, countAttempt, clearAttempts } = require('./attempts');

const MIN_LENGTH = 10;
const MAX_OWN = 8;
// Wörter, die beim Erraten zuerst probiert werden. Was nach dem Weglassen übrig bleibt, muss noch genug hergeben.
const COMMON = ['alumni', 'academic', 'academy', 'gateway', 'verein', 'vorstand', 'mitglied', 'passwort', 'password', 'kennwort', 'geheim', 'secret',
  'administrator', 'admin', 'login', 'hallo', 'hello', 'willkommen', 'welcome', 'letmein', 'iloveyou', 'schweiz', 'zürich', 'zuerich', 'turicum',
  'sommer', 'winter', 'frühling', 'herbst', 'fussball', 'qwertzuiop', 'qwertyuiop', 'qwertz', 'qwerty', 'asdfghjkl', 'asdfgh', 'asdf', 'yxcvbnm', 'abcdefghij', 'abcdef', 'abcd'];

/** Fehlermeldung oder null. user: { username, display_name } */
function passwordProblem(password, user) {
  if (typeof password !== 'string' || password.length < MIN_LENGTH) return `Das neue Passwort muss mindestens ${MIN_LENGTH} Zeichen lang sein.`;
  // bcrypt beachtet nur die ersten 72 Bytes
  if (Buffer.byteLength(password) > 72) return 'Das neue Passwort ist zu lang (höchstens 72 Zeichen).';
  const own = `${user.username} ${user.display_name}`.toLowerCase().split(/[^\p{L}\d]+/u).filter((w) => w.length >= 3);
  let rest = password.toLowerCase();
  for (const word of [...own, ...COMMON].sort((a, b) => b.length - a.length)) rest = rest.split(word).join('');
  const weak = !/\p{L}/u.test(rest) || new Set(rest).size < 5;
  return weak ? 'Dieses Passwort ist zu leicht zu erraten. Nimm zum Beispiel vier zufällige Wörter, ohne deinen Namen und ohne den Namen des Vereins.' : null;
}

/** Prüft das eigene Passwort, mit Sperre nach 8 Fehlversuchen. Liefert { ok } oder { ok: false, wrong, message }. */
async function checkOwnPassword(user, password) {
  const key = `eigenes|${user.id}`;
  if (isLocked(key, MAX_OWN)) return { ok: false, message: 'Zu viele Fehlversuche. Bitte warte 15 Minuten.' };
  if (isBusy()) return { ok: false, message: 'Gerade ist sehr viel los. Bitte versuche es in ein paar Sekunden nochmals.' };
  countAttempt(key); // vor der Prüfung, damit viele gleichzeitige Versuche die Sperre nicht umgehen
  const { password_hash: hash } = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
  if (typeof password !== 'string' || !(await checkPassword(password, hash))) return { ok: false, wrong: true, message: 'Das Passwort ist falsch.' };
  clearAttempts(key);
  return { ok: true };
}

/** Kandidaten, mit denen vor dem Onlinegang alle Konten geprüft werden (npm run online-check, npm run tunnel). */
const GUESSES = ['alumni', 'alumni123', 'alumni2026', 'alumni2027', 'gateway', 'passwort', 'password', 'admin', '123456', '12345678', '1234567890'];
const guessesFor = (u) => [...new Set([...GUESSES, u.username, ...u.display_name.toLowerCase().split(/\s+/)])];

module.exports = { MIN_LENGTH, passwordProblem, checkOwnPassword, guessesFor };
