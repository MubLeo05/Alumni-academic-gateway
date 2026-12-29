'use strict';
// Zweiter Schritt beim Login mit einer Code-App (TOTP nach RFC 6238: 6 Ziffern, alle 30 Sekunden neu). Freiwillig pro Konto.
const crypto = require('node:crypto');
const { db } = require('./db');
const { encrypt, decrypt } = require('./vault');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP = 30;

function toBase32(buf) {
  let bits = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  return bits.match(/.{1,5}/g).map((x) => ALPHABET[parseInt(x.padEnd(5, '0'), 2)]).join('');
}
function fromBase32(text) {
  const bits = [...text].map((c) => ALPHABET.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from((bits.match(/.{8}/g) || []).map((x) => parseInt(x, 2)));
}

const newSecret = () => toBase32(crypto.randomBytes(20));

function codeAt(secret, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = crypto.createHmac('sha1', fromBase32(secret)).update(msg).digest();
  const n = mac.readUInt32BE(mac[19] & 15) & 0x7fffffff;
  return String(n % 1000000).padStart(6, '0');
}

/** Zeitfenster, zu dem der Code passt (eines davor und danach ist erlaubt), oder null. after: schon benutzte Codes gelten nicht nochmals. */
function matchCode(secret, code, after = 0, now = Date.now()) {
  const clean = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(clean)) return null;
  const current = Math.floor(now / 1000 / STEP);
  for (const c of [current, current - 1, current + 1]) {
    if (c > after && crypto.timingSafeEqual(Buffer.from(codeAt(secret, c)), Buffer.from(clean))) return c;
  }
  return null;
}

const setupLink = (secret, username) =>
  `otpauth://totp/${encodeURIComponent(`Alumni Academic Gateway:${username}`)}?secret=${secret}&issuer=${encodeURIComponent('Alumni Academic Gateway')}`;

const hasTotp = (userId) => !!db.prepare('SELECT totp_secret_enc FROM users WHERE id = ?').get(userId).totp_secret_enc;
function enableTotp(userId, secret, counter) {
  db.prepare('UPDATE users SET totp_secret_enc = ?, totp_last = ? WHERE id = ?').run(encrypt(secret), counter, userId);
}
const disableTotp = (userId) => db.prepare('UPDATE users SET totp_secret_enc = NULL, totp_last = 0 WHERE id = ?').run(userId);

/** Stimmt der Code? Jeder Code gilt nur einmal. */
function useCode(userId, code) {
  const u = db.prepare('SELECT totp_secret_enc, totp_last FROM users WHERE id = ?').get(userId);
  const counter = u && u.totp_secret_enc ? matchCode(decrypt(u.totp_secret_enc), code, u.totp_last) : null;
  if (counter === null) return false;
  return db.prepare('UPDATE users SET totp_last = ? WHERE id = ? AND totp_last < ?').run(counter, userId, counter).changes === 1;
}

module.exports = { newSecret, codeAt, matchCode, setupLink, hasTotp, enableTotp, disableTotp, useCode };
