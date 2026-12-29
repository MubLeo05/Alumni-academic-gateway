'use strict';
/*
 * Wer steckt hinter einer Event-Anmeldung?
 *  - guests.user_id: mit Login angemeldet oder vom Mitglied bestätigt («Ja, das war ich») – sicher.
 *  - Sonst wird der Name mit der Mitgliederliste verglichen. Das ist nur eine Vermutung, denn jeder kann
 *    einen fremden Namen eintippen. Das Mitglied kann sie bestätigen oder ablehnen (guests.match_denied).
 * Ein Login gehört über users.member_id fest zu einem Eintrag in der Mitgliederliste. Der Anzeigename des
 * Kontos zählt dafür nicht, weil ihn jede Person selbst ändern kann.
 */
const { db } = require('./db');
const { today } = require('./helpers');
const { ONLINE } = require('./online');

/** Name in vergleichbare Wörter zerlegen: Gross/klein, Akzente, Umlaute (ä = ae = a) und Bindestriche egal. */
function words(name) {
  return String(name || '').toLowerCase().replace(/ß/g, 'ss').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/([aou])e/g, '$1').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
}

/**
 * Sucht das Mitglied zu einem Namen. Zuerst exakt (Reihenfolge egal), sonst nach erstem Vornamen und
 * letztem Nachnamen (z.B. «John Kollegger» = «John Beat Kollegger»). Nur wenn es eindeutig ist.
 */
function findMember(name, members) {
  const w = words(name);
  if (w.length < 2) return null;
  const key = [...w].sort().join(' ');
  const exact = members.filter((m) => m.key === key);
  if (exact.length) return exact.length === 1 ? exact[0] : null;
  const loose = members.filter((m) => m.first && m.last && m.first === w[0] && m.last === w[w.length - 1]);
  return loose.length === 1 ? loose[0] : null;
}

function memberIndex() {
  return db.prepare('SELECT id, name, first_name, last_name, email FROM members WHERE active = 1').all().map((m) => ({
    ...m, key: words(m.name).sort().join(' '), first: words(m.first_name)[0], last: words(m.last_name).pop(),
  }));
}

/** Mitgliedseintrag, der zu einem neuen Konto passt und noch keinem anderen Konto gehört (oder null). */
function memberForNewUser(displayName) {
  const m = findMember(displayName, memberIndex());
  return m && !db.prepare('SELECT 1 FROM users WHERE member_id = ?').get(m.id) ? m.id : null;
}

// So heissen in den Abrechnungen keine Personen, sondern Konten (siehe src/statement.js)
const RESERVED_NAMES = ['Vereinskonto', 'Academic Gateway', 'Alumni Academic Gateway'];

/**
 * Darf sich diese Person so nennen? Verboten sind Namen anderer Personen und Zeichen, die gleich aussehen wie
 * andere (z.B. kyrillische Buchstaben). Liefert eine Fehlermeldung oder null.
 */
function nameProblem(name, user) {
  if (name === user.display_name) return null;
  if (!/^[\p{Script=Latin}\p{M}\d .,'’()&-]+$/u.test(name) || !words(name).length) return 'Der Name enthält Zeichen, die nicht erlaubt sind.';
  const own = db.prepare('SELECT member_id FROM users WHERE id = ?').get(user.id).member_id;
  const others = [
    ...RESERVED_NAMES,
    ...db.prepare('SELECT display_name FROM users WHERE id != ?').all(user.id).map((u) => u.display_name),
    ...db.prepare('SELECT name FROM members WHERE id IS NOT ?').all(own).map((m) => m.name),
  ];
  const w = words(name);
  const key = (list) => [...list].sort().join(' ');
  const taken = others.some((o) => {
    const x = words(o);
    return x.length && (key(x) === key(w) || (x.length > 1 && w.length > 1 && x[0] === w[0] && x[x.length - 1] === w[w.length - 1]));
  });
  return taken ? 'So heisst schon jemand anderes im Verein. Bitte wähle einen anderen Namen.' : null;
}

/** Name laut Mitgliederliste (ohne Eintrag dort: Anzeigename). Gilt überall, wo es um Geld und Freigaben geht. */
const officialName = (userId) => db.prepare('SELECT display_name FROM person_names WHERE id = ?').get(userId).display_name;

/** Name und E-Mail für die Anmeldung mit Login. */
function profileOf(user) {
  const row = db.prepare(
    `SELECT u.id, u.display_name, u.email, u.member_id, m.name AS member_name, m.email AS member_email
     FROM users u LEFT JOIN members m ON m.id = u.member_id WHERE u.id = ?`
  ).get(user.id);
  return { name: row.member_name || row.display_name, email: row.email || row.member_email || '', memberId: row.member_id };
}

/** Fehlende E-Mail im Konto und in der Mitgliederliste ergänzen (vorhandene bleibt unverändert). */
function rememberEmail(user, email) {
  // Im Internet geht an die E-Mail des Kontos der Link für ein neues Passwort: Dort trägt man sie nur unter «Mein Konto» ein
  if (!ONLINE) db.prepare("UPDATE users SET email = ? WHERE id = ? AND COALESCE(email, '') = ''").run(email, user.id);
  db.prepare("UPDATE members SET email = ? WHERE id = (SELECT member_id FROM users WHERE id = ?) AND COALESCE(email, '') = ''").run(email, user.id);
}

/** Alle Anmeldungen einer Person: sichere (mine) und vermutete über den Namen (maybe). */
function registrationsFor(user, eventId = null) {
  const base = `SELECT g.id, g.name, g.event_id, g.committed_at, g.committed_cents, g.paid_at, g.paid_cents, g.checked_in_at, g.created_at,
                       e.name AS event_name, e.date, e.location, e.fee_cents, e.recap_published
                FROM guests g JOIN events e ON e.id = g.event_id`;
  const only = eventId ? ' AND g.event_id = ?' : '';
  const args = eventId ? [eventId] : [];
  const mine = db.prepare(`${base} WHERE g.user_id = ?${only} ORDER BY e.date DESC, g.id`).all(user.id, ...args);
  const { memberId } = profileOf(user);
  let maybe = [];
  if (memberId) {
    const members = memberIndex();
    maybe = db.prepare(`${base} WHERE g.user_id IS NULL AND g.match_denied = 0${only} ORDER BY e.date DESC, g.id`).all(...args)
      .filter((g) => (findMember(g.name, members) || {}).id === memberId);
  }
  return { mine, maybe };
}

/** «Ja, das war ich» / «Nein»: nur bei Anmeldungen, die über den Namen zu dieser Person passen. */
function answerMatch(user, guestId, yes) {
  if (!registrationsFor(user).maybe.some((g) => g.id === guestId)) return false;
  if (yes) db.prepare('UPDATE guests SET user_id = ? WHERE id = ? AND user_id IS NULL').run(user.id, guestId);
  else db.prepare('UPDATE guests SET match_denied = 1 WHERE id = ? AND user_id IS NULL').run(guestId);
  return true;
}

/** Öffentliche Events, für die sich diese Person noch anmelden kann. */
function openSignups(user) {
  const { mine, maybe } = registrationsFor(user);
  const done = new Set([...mine, ...maybe].map((g) => g.event_id));
  const t = today();
  return db.prepare(
    `SELECT id, name, date, location, fee_cents, signup_until FROM events
     WHERE is_public = 1 AND signup_open = 1 AND closed_at IS NULL AND date >= ? AND (signup_until IS NULL OR signup_until >= ?) ORDER BY date`
  ).all(t, t).filter((e) => !done.has(e.id));
}

/** Für die Gästeliste des Vorstands: Map gastId -> 'login' | 'name' | 'denied' */
function guestMembers(guests) {
  const members = memberIndex();
  const map = new Map();
  for (const g of guests) {
    if (g.user_id) map.set(g.id, 'login');
    else if (g.match_denied) map.set(g.id, 'denied');
    else if (findMember(g.name, members)) map.set(g.id, 'name');
  }
  return map;
}

/** Daten für den Abschnitt «Meine Anlässe». */
const myEvents = (user) => ({ ...registrationsFor(user), open: openSignups(user), today: today() });

module.exports = { words, findMember, memberIndex, memberForNewUser, nameProblem, officialName, profileOf, rememberEmail, registrationsFor, answerMatch, guestMembers, myEvents };
