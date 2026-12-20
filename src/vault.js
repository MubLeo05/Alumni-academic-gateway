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
const { DATA_DIR } = require('./db');

const KEY_FILE = path.join(DATA_DIR, 'vault.key');

function loadKey() {
  const fromEnv = process.env.VAULT_KEY;
  if (fromEnv) {
    if (!/^[0-9a-fA-F]{64}$/.test(fromEnv)) throw new Error('VAULT_KEY muss aus 64 Hex-Zeichen bestehen (32 Bytes).');
    return Buffer.from(fromEnv, 'hex');
  }
  if (fs.existsSync(KEY_FILE)) return Buffer.from(fs.readFileSync(KEY_FILE, 'utf8').trim(), 'hex');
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

module.exports = { encrypt, decrypt };
