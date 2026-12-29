'use strict';
// Schutz gegen Passwort-Raten: zählt Versuche pro Schlüssel (z.B. Internetanschluss oder Konto) während 15 Minuten.
const WINDOW_MS = 15 * 60 * 1000;
const attempts = new Map();

const expired = (a) => Date.now() - a.first > WINDOW_MS;

function isLocked(key, max) {
  const a = attempts.get(key);
  return !!a && !expired(a) && a.count >= max;
}
function countAttempt(key) {
  const a = attempts.get(key);
  if (!a || expired(a)) attempts.set(key, { first: Date.now(), count: 1 });
  else a.count++;
}
function uncountAttempt(key) {
  const a = attempts.get(key);
  if (a && a.count > 0) a.count--;
}
const clearAttempts = (key) => attempts.delete(key);

setInterval(() => attempts.forEach((a, key) => { if (expired(a)) attempts.delete(key); }), WINDOW_MS).unref();

module.exports = { isLocked, countAttempt, uncountAttempt, clearAttempts };
