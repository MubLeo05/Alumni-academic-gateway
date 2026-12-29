'use strict';
/*
 * Verschlüsselung für den Passwort-Speicher (AES-256-GCM).
 *
 * Der Schlüssel kommt aus der Umgebungsvariable VAULT_KEY (64 Hex-Zeichen = 32 Bytes).
 * Ohne VAULT_KEY wird beim ersten Start ein Schlüssel erzeugt und in DATA_DIR/vault.key gespeichert.
 * Wichtig: Ohne diesen Schlüssel lassen sich die gespeicherten Passwörter NICHT mehr entschlüsseln
 * – er gehört zur Datensicherung, aber getrennt von der Datenbank aufbewahrt.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { db, DATA_DIR } = require('./db');

const KEY_FILE = path.join(DATA_DIR, 'vault.key');

/** Alles, was mit dem Schlüssel verschlüsselt ist */
const encryptedValues = () => db.prepare(
  `SELECT secret_enc AS v FROM vault_entries
   UNION ALL SELECT value FROM settings WHERE key = 'mail_password_enc' AND value != ''
   UNION ALL SELECT totp_secret_enc FROM users WHERE totp_secret_enc IS NOT NULL`
).all().map((r) => r.v);

function loadKey() {
  const fromEnv = process.env.VAULT_KEY;
  if (fromEnv) {
    if (!/^[0-9a-fA-F]{64}$/.test(fromEnv)) throw new Error('VAULT_KEY muss aus 64 Hex-Zeichen bestehen (32 Bytes).');
    return Buffer.from(fromEnv, 'hex');
  }
  if (fs.existsSync(KEY_FILE)) return Buffer.from(fs.readFileSync(KEY_FILE, 'utf8').trim(), 'hex');
  // Nach einem Umzug ohne Schlüssel nie still einen neuen anlegen: Die alten Einträge wären dann unlesbar, und niemand merkt es.
  if (encryptedValues().length && process.env.VAULT_NEW_KEY !== 'true') {
    throw new Error(`Der Schlüssel des Passwort-Speichers fehlt (${KEY_FILE}). Kopiere vault.key vom bisherigen Ort oder setze VAULT_KEY. `
      + 'Nur wenn er endgültig verloren ist: mit VAULT_NEW_KEY=true starten. Die gespeicherten Passwörter bleiben dann unlesbar und müssen neu erfasst werden.');
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(KEY_FILE, key.toString('hex') + '\n', { mode: 0o600 });
  return key;
}

const KEY = loadKey();

/** Text -> "v1:iv:tag:ciphertext" (Base64) */
function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
}

function decrypt(blob) {
  if (!blob) return '';
  const [v, iv, tag, data] = String(blob).split(':');
  if (v !== 'v1') throw new Error('Unbekanntes Format');
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}

// Falscher Schlüssel (z.B. von einer anderen Kopie): beim Start melden, nicht erst beim Öffnen eines Passworts
const values = encryptedValues();
const readable = (v) => { try { decrypt(v); return true; } catch { return false; } };
if (values.length && !values.some(readable) && process.env.VAULT_NEW_KEY !== 'true') {
  throw new Error('Der Schlüssel des Passwort-Speichers passt nicht zu dieser Datenbank. Bitte den richtigen vault.key oder VAULT_KEY verwenden.');
}

module.exports = { encrypt, decrypt };
