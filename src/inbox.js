'use strict';
/*
 * Antworten der Personen aus dem Vereinspostfach holen und bei der passenden Nachricht zeigen.
 *
 * - Das Postfach wird nur lesend geöffnet: Nichts wird verändert, verschoben, gelöscht oder als gelesen markiert.
 * - Übernommen werden nur E-Mails, die auf eine Antwort von der Website reagieren. Das erkennt man an der
 *   Kennung (Message-ID), auf die sich jede Antwort bezieht. Von allen anderen E-Mails liest die Website nur
 *   technische Kopfzeilen und speichert nichts. Unzustellbar-Meldungen werden dazu ganz gelesen.
 * - Anhänge bleiben im Postfach; auf der Website steht nur, dass es welche gibt.
 */
const { ImapFlow } = require('imapflow');
const { default: PostalMime } = require('postal-mime');
const { db, getSetting, setSetting, tx } = require('./db');
const { mailSettings, mailReady, mailPassword } = require('./mail');

const EVERY_MINUTES = 5;
const MAX_SOURCE = 10 * 1024 * 1024; // mehr lädt die Website nie herunter (grosse Anhänge braucht sie nicht)
const MAX_TEXT = 20000;
const MAX_IDS = 200;

const inboxReady = () => mailReady() && !!mailSettings().imapHost;
const state = { at: null, error: null };
let running = null;

const idsIn = (text) => (String(text || '').match(/<[^<>\s]{3,300}>/g) || []).slice(-MAX_IDS);
const sqlTime = (d) => new Date(d).toISOString().slice(0, 19).replace('T', ' ');

/** Zu welcher Nachricht gehört eine E-Mail mit diesen Kennungen? Die letzte (neueste) zählt zuerst. */
function messageFor(ids) {
  const find = db.prepare('SELECT message_id FROM message_replies WHERE mail_id = ?');
  for (const id of ids.reverse()) {
    const row = find.get(id);
    if (row) return row.message_id;
  }
  return null;
}

/** Nur für E-Mails ohne Textfassung: HTML grob in Text umwandeln (angezeigt wird immer reiner Text). */
function htmlToText(html) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', eacute: 'é', egrave: 'è', agrave: 'à', laquo: '«', raquo: '»' };
  // Die Muster dürfen nicht über ein weiteres «<» hinaus suchen: Sonst könnte eine präparierte E-Mail die Website lahmlegen.
  let hidden = null;
  const visible = html.slice(0, 500000).split(/(?=<)/).filter((part) => {
    const tag = /^<(\/?)(style|script|title)\b/i.exec(part);
    if (hidden) {
      if (!tag || !tag[1] || tag[2].toLowerCase() !== hidden) return false;
      hidden = null;
    } else if (tag && !tag[1]) {
      hidden = tag[2].toLowerCase();
      return false;
    }
    return true;
  }).join('');
  return visible
    .replace(/\s+/g, ' ')
    .replace(/<br\b[^<>]*>|<\/(p|div|tr|li|h[1-6]|blockquote)\s*>/gi, '\n')
    .replace(/<[^<>]*>/g, '')
    .replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z]+);/gi, (all, e) => {
      if (e[0] !== '#') return named[e] || all;
      const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    })
    .replace(/[ \t]*\n[ \t]*/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Trennt den neuen Text vom Zitat der früheren E-Mail (das Zitat bleibt aufklappbar, nichts geht verloren). */
function splitQuote(text) {
  const lines = text.split('\n');
  const intro = /^(Am|On|Le)\b.{8,300}(schrieb|wrote|a écrit)\b.*:\s*$/;
  let cut = lines.findIndex((l, i) =>
    intro.test(l) || intro.test(`${l} ${lines[i + 1] || ''}`)
    || /^-{2,}\s*(Original|Ursprüngliche)/i.test(l)
    || (/^(Von|From): /.test(l) && lines.slice(i + 1, i + 7).some((x) => /^(Betreff|Subject): /.test(x))));
  if (cut < 0) {
    // Zitat ohne Einleitung: ab hier beginnen alle Zeilen mit «>»
    let i = lines.length;
    while (i > 0 && (/^\s*>/.test(lines[i - 1]) || !lines[i - 1].trim())) i--;
    if (lines.slice(i).some((l) => /^\s*>/.test(l))) cut = i;
  }
  const own = cut < 0 ? text : lines.slice(0, cut).join('\n').trim();
  // Antwort steht unter oder im Zitat: alles zeigen
  return cut < 0 || !own ? { text: text.trim(), quoted: '' } : { text: own, quoted: lines.slice(cut).join('\n').trim() };
}

async function store(messageId, source, received) {
  const mail = await PostalMime.parse(source);
  const text = (mail.text || htmlToText(mail.html || '')).replace(/\r\n?/g, '\n').trim();
  const auto = mail.headers.some((h) => (h.key === 'auto-submitted' && !/^no\b/i.test(h.value)) || (h.key === 'content-type' && /^multipart\/report/i.test(h.value)));
  const bounce = mail.headers.some((h) => h.key === 'content-type' && /^multipart\/report/i.test(h.value));
  const from = mail.from || {};
  tx(() => {
    const added = db.prepare(
      `INSERT OR IGNORE INTO message_incoming (message_id, mail_id, from_name, from_email, body, attachments, auto, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(messageId, mail.messageId || `ohne-kennung:${messageId}:${sqlTime(received)}`, String(from.name || '').slice(0, 150) || null,
      String(from.address || 'unbekannt').slice(0, 200), (text || '(kein Text)').slice(0, MAX_TEXT), mail.attachments.length, auto ? 1 : 0, sqlTime(received));
    // Wieder öffnen, damit der Vorstand es sieht. Abwesenheitsmeldungen zählen nicht, Unzustellbar-Meldungen schon.
    if (added.changes && (!auto || bounce)) db.prepare('UPDATE messages SET done_at = NULL, done_by = NULL WHERE id = ?').run(messageId);
  });
}

function createClient() {
  const s = mailSettings();
  const client = new ImapFlow({
    host: s.imapHost, port: 993, secure: true, auth: { user: s.username, pass: mailPassword() },
    logger: false, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 60000,
  });
  client.on('error', () => {}); // Fehler kommen auch bei der laufenden Abfrage an
  return client;
}

async function fetchReplies() {
  const first = db.prepare('SELECT MIN(created_at) AS t FROM message_replies WHERE mail_id IS NOT NULL').get().t;
  const client = createClient();
  try {
    await client.connect();
    const box = await client.mailboxOpen('INBOX', { readOnly: true });
    if (!first) return; // noch nie geantwortet: Verbindung geprüft, nichts zu suchen
    // Position merken, damit jede E-Mail nur einmal angeschaut wird
    const [validity, last] = getSetting('mail_inbox_pos', '').split(':');
    const known = validity === String(box.uidValidity) ? Number(last) : 0;
    const since = new Date(new Date(`${first.replace(' ', 'T')}Z`).getTime() - 24 * 3600 * 1000);
    const uids = ((await client.search(known ? { uid: `${known + 1}:*` } : { since }, { uid: true })) || []).filter((u) => u > known);
    let newest = Math.max(known, (box.uidNext || 1) - 1);
    if (uids.length) {
      const found = [];
      for await (const m of client.fetch(uids, { uid: true, internalDate: true, headers: ['in-reply-to', 'references', 'content-type'] }, { uid: true })) {
        const head = m.headers.toString('utf8').replace(/\r?\n[ \t]+/g, ' ');
        const line = (name) => (new RegExp(`^${name}:(.*)$`, 'im').exec(head) || [])[1] || '';
        const report = /^\s*multipart\/report/i.test(line('content-type'));
        const messageId = messageFor([...idsIn(line('references')), ...idsIn(line('in-reply-to'))]);
        if (messageId || report) found.push({ uid: m.uid, date: m.internalDate, messageId });
        newest = Math.max(newest, m.uid);
      }
      for (const f of found) {
        const m = await client.fetchOne(f.uid, { source: { maxLength: MAX_SOURCE } }, { uid: true });
        if (!m || !m.source) continue;
        const messageId = f.messageId || messageFor(idsIn(m.source.toString('latin1')));
        // Eine kaputte E-Mail darf die anderen nicht aufhalten
        if (messageId) await store(messageId, m.source, f.date || new Date()).catch((err) => console.error(`[E-Mail] Eine Antwort war nicht lesbar: ${err.name}`));
      }
    }
    setSetting('mail_inbox_pos', `${box.uidValidity}:${newest}`);
  } finally {
    await client.logout().catch(() => client.close());
  }
}

/** Holt neue Antworten. Liefert null oder eine Fehlermeldung in verständlichen Worten. Läuft nie doppelt. */
function checkInbox() {
  if (!inboxReady()) return Promise.resolve(null);
  running ||= fetchReplies()
    .then(() => { state.error = null; })
    .catch((err) => {
      console.error(`[E-Mail] Postfach abrufen fehlgeschlagen: ${err.code || err.serverResponseCode || err.name}`);
      state.error = err.authenticationFailed
        ? 'Das Postfach hat die Anmeldung abgelehnt. Bitte Benutzername und Passwort prüfen.'
        : 'Das Postfach konnte nicht abgerufen werden. Bitte Server und Internetverbindung prüfen.';
    })
    .then(() => { state.at = sqlTime(Date.now()); running = null; return state.error; });
  return running;
}

/** Regelmässig abrufen, solange die Website läuft */
function startInbox() {
  setTimeout(checkInbox, 5000).unref();
  setInterval(checkInbox, EVERY_MINUTES * 60 * 1000).unref();
}

const inboxState = () => ({ ready: inboxReady(), minutes: EVERY_MINUTES, ...state });

module.exports = { checkInbox, startInbox, inboxState, inboxReady, splitQuote, htmlToText };
