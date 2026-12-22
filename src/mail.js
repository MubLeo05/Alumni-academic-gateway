'use strict';
/*
 * E-Mail-Versand für Antworten auf Nachrichten aus dem Kontaktformular.
 *
 * Die Zugangsdaten gibt der Admin unter Admin → Einstellungen ein. Das Passwort liegt verschlüsselt in der
 * Datenbank (gleicher Schlüssel wie der Passwort-Speicher, siehe src/vault.js) und wird nie wieder angezeigt.
 * Verbindungen sind immer verschlüsselt: Port 465 (TLS) oder 587 (STARTTLS, zwingend).
 */
const nodemailer = require('nodemailer');
const { getSetting, setSetting } = require('./db');
const { encrypt, decrypt } = require('./vault');

const DEFAULT_ADDRESS = 'alumni@academic-gateway.ch';
const DEFAULT_HOST = 'asmtp.mail.hostpoint.ch'; // Das Vereinspostfach liegt bei Hostpoint
const PORTS = [587, 465];
const HOST_RE = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/i;
// Genau eine Adresse, ohne Trennzeichen: Eine Antwort soll nie an mehrere Personen gehen.
const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

const isEmail = (v) => typeof v === 'string' && v.length <= 200 && EMAIL_RE.test(v);

/** Einstellungen für die Anzeige, ohne Passwort */
function mailSettings() {
  return {
    address: getSetting('mail_address', DEFAULT_ADDRESS),
    host: getSetting('mail_host', DEFAULT_HOST),
    port: Number(getSetting('mail_port', '587')),
    username: getSetting('mail_username', ''),
    hasPassword: !!getSetting('mail_password_enc', ''),
  };
}

/** Kann die Website E-Mails verschicken? */
function mailReady() {
  const s = mailSettings();
  return !!(s.address && s.host && s.username && s.hasPassword);
}

/** Speichert die Einstellungen. Liefert eine Fehlermeldung oder null. Leeres Passwort = bisheriges behalten. */
function saveMailSettings({ address, host, port, username, password }) {
  if (!isEmail(address)) return 'Die Absender-Adresse ist ungültig.';
  if (!HOST_RE.test(host)) return 'Der Postausgangs-Server ist ungültig (Beispiel: mail.beispiel.ch).';
  if (!PORTS.includes(port)) return 'Bitte wähle Port 587 oder 465.';
  if (!username) return 'Bitte gib den Benutzernamen des Postfachs an.';
  const old = mailSettings();
  // Das gespeicherte Passwort nie an einen anderen Server oder für ein anderes Konto verwenden
  if (!password && (!old.hasPassword || old.host !== host || old.username !== username)) {
    return 'Bitte gib das Passwort des Postfachs ein.';
  }
  setSetting('mail_address', address);
  setSetting('mail_host', host);
  setSetting('mail_port', port);
  setSetting('mail_username', username);
  if (password) setSetting('mail_password_enc', encrypt(password));
  return null;
}

/** Zugangsdaten entfernen: Die Website verschickt danach keine E-Mails mehr. */
function clearMailAccess() {
  setSetting('mail_password_enc', '');
}

/**
 * Schickt eine Text-E-Mail an genau eine Adresse. Wirft bei Fehlern (siehe mailError).
 * err.maybeSent: Es ist offen, ob die E-Mail trotzdem angekommen ist.
 */
async function sendMail({ to, subject, text }) {
  const s = mailSettings();
  if (!mailReady()) throw Object.assign(new Error('E-Mail-Versand nicht eingerichtet'), { code: 'NOTREADY' });
  if (!isEmail(to)) throw Object.assign(new Error('Ungültige Empfängeradresse'), { code: 'EENVELOPE' });
  const transport = nodemailer.createTransport({
    host: s.host, port: s.port, secure: s.port === 465, requireTLS: true,
    auth: { user: s.username, pass: decrypt(getSetting('mail_password_enc', '')) },
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000,
    disableFileAccess: true, disableUrlAccess: true,
  });
  try {
    // Zuerst nur verbinden und anmelden: Scheitert das, ging sicher keine E-Mail weg.
    await transport.verify();
    await transport.sendMail({
      from: { name: getSetting('club_name', 'Alumni Academic Gateway'), address: s.address },
      to: { name: '', address: to }, subject, text,
    }).catch((err) => {
      // Verbindung während des Versands verloren, ohne Absage des Servers: offen, ob die E-Mail ankam
      err.maybeSent = !err.responseCode && ['ETIMEDOUT', 'ECONNECTION', 'ESOCKET'].includes(err.code);
      throw err;
    });
  } finally {
    transport.close();
  }
}

/** Fehler in verständlichen Worten */
function mailError(err) {
  if (err.code === 'NOTREADY') return 'Der E-Mail-Versand ist noch nicht eingerichtet.';
  if (err.code === 'EAUTH') return 'Das Postfach hat die Anmeldung abgelehnt. Benutzername oder Passwort stimmen nicht, oder der Anbieter erlaubt den Versand über andere Programme nicht.';
  if (err.code === 'EENVELOPE') return 'Der Mailserver hat die Absender- oder Empfängeradresse abgelehnt.';
  if (err.code === 'EDNS' || err.code === 'ECONNECTION' || err.code === 'ETLS' || err.code === 'ESOCKET') return 'Der Mailserver ist nicht sicher erreichbar. Bitte prüfe Server, Port und Internetverbindung.';
  if (err.code === 'ETIMEDOUT') return 'Der Mailserver hat nicht rechtzeitig geantwortet.';
  return 'Der Mailserver hat die E-Mail nicht angenommen.';
}

module.exports = { PORTS, isEmail, mailSettings, mailReady, saveMailSettings, clearMailAccess, sendMail, mailError };
