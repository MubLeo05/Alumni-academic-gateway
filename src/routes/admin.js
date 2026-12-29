'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { db, getSetting, setSetting } = require('../db');
const { requireRole, withUploads } = require('../middleware');
const { flash, str, removeFile, randomPassword, parseAmount, centsToInput, isIsoDate, today } = require('../helpers');
const { POSITIONS, ACCOUNT_TYPES, positionsOf, positionsValue } = require('../permissions');
const { FIELDS, FLAGS, siteContent, saveSiteContent } = require('../site');
const Photos = require('../photos');
const { pagesState, setPagesEnabled, publishPages, missing } = require('../pages');
const { memberForNewUser } = require('../identity');
const { endSessions } = require('../session-store');
const Mail = require('../mail');
const { checkInbox, inboxReady } = require('../inbox');
const Totp = require('../totp');
const Elections = require('../elections');
const { backupState, runBackup } = require('../backup');
const { deleteAccount } = require('../accounts');
const { isTestPhase, endTestPhase } = require('../testphase');

const router = express.Router();
router.use(requireRole('admin'));

const USERNAME_RE = /^[a-zA-Z0-9._-]{3,40}$/;

function otherActiveAdmins(userId) {
  return db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND id != ?").get(userId).n;
}

// ---------- Benutzer ----------
const accountTypeOf = (v) => (['mitglied', 'schule'].includes(v) ? v : 'vorstand');
const checked = (v) => [].concat(v).includes('1'); // Checkbox + Hidden-Feld liefern evtl. ['0', '1']

/**
 * Liest Ämter (Checkboxen, mehrere möglich) und Admin-Recht aus dem Formular.
 * Jedes Amt darf nur ein aktives Konto haben.
 */
function readPositionFields(req, selfId) {
  // Kontotyp: Vereinsmitglieder und die Schule haben nie ein Amt und nie Admin-Rechte
  const accountType = accountTypeOf(req.body.account_type);
  if (accountType !== 'vorstand') return { position: null, role: 'vorstand', accountType, error: null };
  const keys = [].concat(req.body.positions || []).filter((k) => POSITIONS[k]);
  const position = positionsValue(keys);
  const role = checked(req.body.is_admin) ? 'admin' : 'vorstand';
  let error = null;
  const others = db.prepare('SELECT display_name, position FROM users WHERE active = 1 AND id != ?').all(selfId || 0);
  for (const k of keys) {
    const holder = others.find((o) => positionsOf(o).includes(k));
    if (holder) {
      error = `Das Amt «${POSITIONS[k]}» hat bereits ${holder.display_name}. Entferne es dort zuerst.`;
      break;
    }
  }
  return { position, role, accountType, error };
}

/** Mitglieder für die Auswahl «gehört zu» (schon verknüpfte ausgeblendet, ausser das eigene) */
const memberChoices = (userId = 0) => db.prepare(
  `SELECT id, name FROM members WHERE id NOT IN (SELECT member_id FROM users WHERE member_id IS NOT NULL AND id != ?)
   ORDER BY last_name COLLATE NOCASE, first_name COLLATE NOCASE`
).all(userId);
/** Auswahl lesen: undefined = nicht im Formular, null = keines */
function readMemberId(req, userId = 0) {
  if (req.body.member_id === undefined) return undefined;
  const id = Number(req.body.member_id);
  return memberChoices(userId).some((m) => m.id === id) ? id : null;
}

/** Mit der Verknüpfung wechselt das Stimmrecht. Deshalb nie während einer Wahl und nie beim eigenen Konto. */
function linkProblem(u, req) {
  if (u.id === (req.impersonator || req.user).id) return 'Zu welchem Mitglied dein eigenes Konto gehört, kann nur ein anderer Admin ändern.';
  if (u.member_id !== null && Elections.allVotes().some((v) => ['kandidatur', 'bereit', 'offen'].includes(v.state))) return 'Während einer Wahl oder Abstimmung kann die Verknüpfung mit der Mitgliederliste nicht geändert werden, weil damit das Stimmrecht wechselt.';
  return null;
}

router.get('/', (req, res) => res.redirect('/mitgliederbereich/admin/benutzer'));

const TYPE_ORDER = Object.keys(ACCOUNT_TYPES);
const MEMBER_TYPE_ORDER = ['ordentlich', 'ausserordentlich', 'assoziiert'];
const byName = (a, b) => a.display_name.localeCompare(b.display_name, 'de');
/** Rang des höchsten Amts in der Reihenfolge von POSITIONS, ohne Amt zuletzt */
const positionRank = (u) => { const [first] = positionsOf(u); return first ? Object.keys(POSITIONS).indexOf(first) : 99; };
/** Nach Art: Vorstand (nach Amt), Vereinsmitglieder (nach Mitgliedstyp), Schule; deaktivierte Konten jeweils am Schluss */
const byType = (a, b) => TYPE_ORDER.indexOf(a.account_type) - TYPE_ORDER.indexOf(b.account_type)
  || b.active - a.active
  || (a.account_type === 'vorstand'
    ? positionRank(a) - positionRank(b)
    : (MEMBER_TYPE_ORDER.indexOf(a.member_type) + 1 || 99) - (MEMBER_TYPE_ORDER.indexOf(b.member_type) + 1 || 99))
  || byName(a, b);

router.get('/benutzer', (req, res) => {
  const all = db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.email, u.role, u.position, u.account_type, u.active, u.must_change_password, u.last_login_at, m.member_type
       FROM users u LEFT JOIN members m ON m.id = u.member_id`
    )
    .all();
  const sort = req.query.sortieren === 'name' ? 'name' : 'art';
  const type = TYPE_ORDER.includes(req.query.art) ? req.query.art : '';
  res.render('admin/users', {
    title: 'Benutzer', sort, type,
    users: all.filter((u) => !type || u.account_type === type).sort(sort === 'name' ? byName : byType),
    counts: Object.fromEntries(TYPE_ORDER.map((t) => [t, all.filter((u) => u.account_type === t).length])),
    total: all.length,
  });
});

router.get('/benutzer/neu', (req, res) => {
  const accountType = accountTypeOf(req.query.typ);
  res.render('admin/user-form', {
    title: 'Neuer Benutzer', u: { role: 'vorstand', position: null, account_type: accountType, active: 1 }, isNew: true, members: memberChoices(),
  });
});

router.post('/benutzer/neu', (req, res) => {
  const username = str(req.body.username, 40);
  const displayName = str(req.body.display_name, 100);
  const email = str(req.body.email, 200);
  const { position, role, accountType, error: posError } = readPositionFields(req, null);
  const form = { username, display_name: displayName, email, role, position, account_type: accountType, active: 1 };

  const error =
    !USERNAME_RE.test(username) ? 'Benutzername: 3 bis 40 Zeichen, nur Buchstaben, Zahlen, Punkt, Binde- oder Unterstrich.'
    : !displayName ? 'Bitte gib einen Namen an.'
    : posError ? posError
    : db.prepare('SELECT 1 FROM users WHERE username = ?').get(username) ? 'Dieser Benutzername ist schon vergeben.'
    : null;
  if (error) {
    res.locals.flash = [{ type: 'error', message: error }];
    return res.status(400).render('admin/user-form', { title: 'Neuer Benutzer', u: form, isNew: true, members: memberChoices() });
  }

  const password = randomPassword();
  db.prepare(
    `INSERT INTO users (username, display_name, email, password_hash, role, position, account_type, member_id, must_change_password)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`
  ).run(username, displayName, email || null, bcrypt.hashSync(password, 12), role, position, accountType,
    accountType === 'schule' ? null : readMemberId(req) || memberForNewUser(displayName));
  flash(
    req,
    'success',
    `Benutzer «${username}» erstellt. Startpasswort: ${password} (bitte sicher weitergeben, es wird nur jetzt angezeigt). Beim ersten Login muss es geändert werden.`
  );
  res.redirect('/mitgliederbereich/admin/benutzer');
});

function loadTarget(req, res) {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(req.params.id));
  if (!u) res.status(404).render('error', { title: 'Nicht gefunden', message: 'Benutzer nicht gefunden.' });
  return u;
}

router.get('/benutzer/:id', (req, res) => {
  const u = loadTarget(req, res);
  if (!u) return;
  res.render('admin/user-form', { title: `Benutzer: ${u.display_name}`, u, isNew: false, members: memberChoices(u.id) });
});

router.post('/benutzer/:id', (req, res) => {
  const u = loadTarget(req, res);
  if (!u) return;
  const displayName = str(req.body.display_name, 100);
  const email = str(req.body.email, 200);
  const active = checked(req.body.active) ? 1 : 0;
  const { position, role, accountType, error: posError } = readPositionFields(req, u.id);

  let error = null;
  if (!displayName) error = 'Bitte gib einen Namen an.';
  else if (posError && active) error = posError;
  else if (u.role === 'admin' && (role !== 'admin' || !active) && otherActiveAdmins(u.id) === 0)
    error = 'Es muss immer mindestens ein aktiver Admin bestehen bleiben.';
  // Das Schul-Login gehört nie zu einem Mitglied (sonst hätte es ein Stimmrecht)
  const memberId = accountType === 'schule' ? null : readMemberId(req, u.id);
  if (!error && memberId !== undefined && memberId !== u.member_id) error = linkProblem(u, req);
  if (error) {
    flash(req, 'error', error);
    return res.redirect(`/mitgliederbereich/admin/benutzer/${u.id}`);
  }

  // Deaktivierte Konten geben ihr Amt ab, damit es neu besetzt werden kann.
  db.prepare('UPDATE users SET display_name = ?, email = ?, role = ?, position = ?, account_type = ?, active = ? WHERE id = ?').run(
    displayName, email || null, role, active ? position : null, accountType, active, u.id
  );
  if (memberId !== undefined) db.prepare('UPDATE users SET member_id = ? WHERE id = ?').run(memberId, u.id);
  if (!active) endSessions(u.id);
  flash(req, 'success', 'Benutzer gespeichert.');
  res.redirect('/mitgliederbereich/admin/benutzer');
});

router.post('/benutzer/:id/passwort', (req, res) => {
  const u = loadTarget(req, res);
  if (!u) return;
  const password = randomPassword();
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?').run(bcrypt.hashSync(password, 12), u.id);
  endSessions(u.id);
  flash(req, 'success', `Neues Startpasswort für «${u.username}»: ${password} (wird nur jetzt angezeigt).`);
  res.redirect('/mitgliederbereich/admin/benutzer');
});

// Handy verloren: zweiten Schritt für eine andere Person ausschalten
router.post('/benutzer/:id/code-app-aus', (req, res) => {
  const u = loadTarget(req, res);
  if (!u) return;
  if (req.impersonator || u.id === req.user.id) flash(req, 'error', 'Beim eigenen Konto geht das nur unter «Mein Konto», mit deinem Passwort.');
  else {
    Totp.disableTotp(u.id);
    endSessions(u.id);
    console.log(`[Konto] ${req.user.username} hat den zweiten Schritt von ${u.username} ausgeschaltet`);
    flash(req, 'success', `${u.display_name} kann sich wieder nur mit dem Passwort anmelden.`);
  }
  res.redirect(`/mitgliederbereich/admin/benutzer/${u.id}`);
});

// Konto löschen, zum Beispiel nach einem Löschbegehren
router.post('/benutzer/:id/loeschen', (req, res) => {
  const u = loadTarget(req, res);
  if (!u) return;
  if (req.impersonator || u.active) {
    flash(req, 'error', u.active ? 'Bitte deaktiviere das Konto zuerst.' : 'Das geht nur vom eigenen Konto aus.');
    return res.redirect(`/mitgliederbereich/admin/benutzer/${u.id}`);
  }
  const { complete } = deleteAccount(u);
  flash(req, 'success', complete ? `Das Konto von ${u.display_name} ist gelöscht.`
    : `Login, E-Mail, Foto und Angaben von ${u.display_name} sind gelöscht. Nur der Name bleibt, weil er in Buchungen, Abrechnungen oder Beschlüssen steht.`);
  res.redirect('/mitgliederbereich/admin/benutzer');
});

// «Ansicht als …»: Der einzige Weg zu einem anderen Konto führt über diese Liste, immer vom eigenen Konto aus.
// Beenden: src/routes/auth.js, was im Ansichtsmodus erlaubt ist: src/middleware.js.
router.post('/benutzer/:id/ansicht', (req, res) => {
  const back = '/mitgliederbereich/admin/benutzer';
  if (req.impersonator) {
    flash(req, 'error', `Geh zuerst zurück zu deinem eigenen Konto (${req.impersonator.display_name}).`);
    return res.redirect(back);
  }
  const u = loadTarget(req, res);
  if (!u) return;
  if (u.id === req.user.id || !u.active) {
    flash(req, 'error', u.active ? 'Das ist dein eigenes Konto.' : 'Dieses Konto ist deaktiviert.');
    return res.redirect(back);
  }
  req.session.impersonatorId = req.user.id;
  req.session.userId = u.id;
  delete req.session.vaultUntil; // Passwort-Speicher beim Wechsel immer sperren
  delete req.session.csrf; // Formulare in noch offenen Fenstern würden sonst im Namen der anderen Person speichern
  console.log(`[Ansicht] ${req.user.username} sieht die Seite als «${u.display_name}» (${new Date().toISOString()})`);
  res.redirect('/mitgliederbereich'); // Wer man gerade ist, steht im gelben Balken (views/partials/header.ejs)
});

// ---------- Einstellungen ----------
router.get('/einstellungen', (req, res) => {
  res.render('admin/settings', {
    title: 'Einstellungen',
    backup: backupState(), mail: Mail.mailSettings(), mailReady: Mail.mailReady(), MAIL_PORTS: Mail.PORTS,
    s: {
      club_name: getSetting('club_name', 'Alumni Academic Gateway'),
      opening_balance: centsToInput(getSetting('opening_balance_cents', '0')),
      opening_balance_date: getSetting('opening_balance_date', ''),
      categories: getSetting('categories', 'Event, Material, Verpflegung, Raummiete, Werbung, Mitgliederbeiträge, Sponsoring, Spesen, Diverses'),
      test_phase: isTestPhase(),
      votes: db.prepare('SELECT COUNT(*) AS n FROM member_votes').get().n,
      polls: db.prepare('SELECT COUNT(*) AS n FROM polls').get().n,
    },
  });
});

// ---------- Öffentliche Website: Texte und Einstellungen ----------
router.get('/website', (req, res) => {
  res.render('admin/website', { title: 'Öffentliche Website', c: siteContent(), FIELDS, FLAGS, photos: Photos.allPhotos(), pages: pagesState(), board: boardUsers() });
});

// Angaben und Porträts für die Vorstandsliste auf der Seite «Verein»
const boardUsers = () => db.prepare(
  "SELECT id, display_name, degree, degree_year, occupation, photo, photo_original, photo_crop FROM users WHERE active = 1 AND account_type = 'vorstand' AND position IS NOT NULL ORDER BY display_name"
).all();

// Ein Formular für alle, damit beim Speichern keine Eingabe bei einer anderen Person verloren geht
router.post('/website/vorstand', (req, res) => {
  const thisYear = Number(today().slice(0, 4));
  const save = db.prepare('UPDATE users SET degree = ?, degree_year = ?, occupation = ? WHERE id = ?');
  const errors = [];
  for (const u of boardUsers()) {
    if (req.body[`degree_${u.id}`] === undefined) continue;
    const degree = str(req.body[`degree_${u.id}`], 80);
    const year = str(req.body[`degree_year_${u.id}`], 10);
    if (year && !degree) errors.push(`${u.display_name}: Trage zum Jahr auch den Abschluss ein.`);
    else if (year && !(/^\d{4}$/.test(year) && year >= 1950 && year <= thisYear)) errors.push(`${u.display_name}: Das Jahr des Abschlusses muss zwischen 1950 und ${thisYear} liegen.`);
    else save.run(degree || null, year ? Number(year) : null, str(req.body[`occupation_${u.id}`], 120) || null, u.id);
  }
  if (errors.length) flash(req, 'error', `Nicht gespeichert bei ${errors.join(' ')}`);
  else flash(req, 'success', 'Angaben zum Vorstand gespeichert.');
  res.redirect('/mitgliederbereich/admin/website#vorstand');
});

router.post('/website/vorstand/:id/foto', withUploads('files'), (req, res) => {
  const user = boardUsers().find((u) => u.id === Number(req.params.id));
  let error = req.uploadError || (!user ? 'Diese Person ist nicht im Vorstand.' : !req.files.length ? 'Bitte wähle ein Foto aus.' : null);
  if (!error) error = Photos.setPortrait(user, req.files, { crop: req.body.crop, source: req.body.source });
  (req.files || []).forEach((f) => removeFile(f.path));
  flash(req, error ? 'error' : 'success', error || `Foto von ${user.display_name} gespeichert.`);
  res.redirect('/mitgliederbereich/admin/website#vorstand');
});

router.post('/website/vorstand/:id/foto-loeschen', (req, res) => {
  const user = boardUsers().find((u) => u.id === Number(req.params.id));
  if (user && user.photo) {
    Photos.deletePortrait(user);
    flash(req, 'success', `Foto von ${user.display_name} entfernt.`);
  }
  res.redirect('/mitgliederbereich/admin/website#vorstand');
});

// Kopie der öffentlichen Seiten auf GitHub Pages: einschalten, sofort aktualisieren, ausschalten
router.post('/website/pages', async (req, res) => {
  const off = req.body.aktion === 'aus';
  const problem = off ? null : missing();
  if (problem) flash(req, 'error', problem);
  else {
    setPagesEnabled(!off);
    const error = off ? null : await publishPages({ force: true });
    if (error) flash(req, 'error', error);
    else flash(req, 'success', off
      ? 'Automatisches Aktualisieren ausgeschaltet. Die letzte Fassung bleibt online, bis du sie auf GitHub entfernst.'
      : 'Hochgeladen. In ein paar Minuten ist die neue Fassung online.');
  }
  res.redirect('/mitgliederbereich/admin/website#pages');
});

router.post('/website/fotos/:id/startbild', (req, res) => {
  Photos.setHero(Number(req.params.id));
  flash(req, 'success', 'Startbild geändert.');
  res.redirect('/mitgliederbereich/admin/website#fotos');
});

router.post('/website/fotos/:id/loeschen', (req, res) => {
  if (Photos.deletePhoto(Number(req.params.id))) flash(req, 'success', 'Foto von der Website entfernt und gelöscht.');
  res.redirect('/mitgliederbereich/admin/website#fotos');
});

router.post('/website', (req, res) => {
  const error = saveSiteContent(req.body);
  if (error) {
    flash(req, 'error', error);
    return res.redirect('/mitgliederbereich/admin/website');
  }
  flash(req, 'success', 'Website gespeichert. Die Änderungen sind sofort öffentlich sichtbar.');
  res.redirect('/mitgliederbereich/admin/website');
});

// Testphase endgültig beenden: Die Test-Werkzeuge verschwinden, ein Wiedereinschalten gibt es nicht.
router.post('/testphase/beenden', (req, res) => {
  if (isTestPhase()) {
    if (req.body.sicher !== '1') {
      flash(req, 'error', 'Bitte bestätige zuerst, dass du die Testphase endgültig beenden willst.');
      return res.redirect('/mitgliederbereich/admin/einstellungen#testphase');
    }
    endTestPhase();
    console.log(`[Testphase] endgültig beendet von ${(req.impersonator || req.user).username} (${new Date().toISOString()})`);
    flash(req, 'success', 'Die Testphase ist beendet. Die «Ansicht als …» ist ab jetzt nur noch zum Anschauen.');
  }
  res.redirect('/mitgliederbereich/admin/einstellungen');
});

// ---------- Datensicherung ----------
router.post('/sicherung', async (req, res) => {
  const error = await runBackup();
  flash(req, error ? 'error' : 'success', error || 'Gesichert.');
  res.redirect('/mitgliederbereich/admin/einstellungen#sicherung');
});

// ---------- E-Mail-Versand ----------
router.post('/email', (req, res) => {
  const error = Mail.saveMailSettings({
    address: str(req.body.address, 200), host: str(req.body.host, 253),
    imapHost: str(req.body.imap_host, 253), port: Number(req.body.port),
    username: str(req.body.username, 200),
    password: typeof req.body.password === 'string' ? req.body.password.slice(0, 500) : '',
  });
  flash(req, error ? 'error' : 'success', error || 'E-Mail-Versand gespeichert. Prüfe ihn jetzt mit einer Test-E-Mail.');
  res.redirect('/mitgliederbereich/admin/einstellungen#email');
});

// Test-E-Mail vom Vereinspostfach an sich selbst: erreicht keine andere Person
router.post('/email/test', async (req, res) => {
  const { address } = Mail.mailSettings();
  try {
    await Mail.sendMail({
      to: address, subject: 'Test der Vereinswebsite',
      text: 'Diese Test-E-Mail hat die Vereinswebsite verschickt. Der Versand funktioniert.\n',
    });
    flash(req, 'success', `Test-E-Mail verschickt. Schau im Postfach ${address} nach, ob sie angekommen ist.`);
    // Auch den Empfang prüfen (nur lesen)
    const error = await checkInbox();
    if (error) flash(req, 'error', `Der Empfang klappt noch nicht. ${error}`);
    else if (inboxReady()) flash(req, 'success', 'Der Posteingang ist erreichbar.');
  } catch (err) {
    console.error(`[E-Mail] Test fehlgeschlagen: ${err.code || ''} ${err.responseCode || ''}`);
    flash(req, 'error', `Der Test hat nicht geklappt. ${Mail.mailError(err)}`);
  }
  res.redirect('/mitgliederbereich/admin/einstellungen#email');
});

router.post('/email/entfernen', (req, res) => {
  Mail.clearMailAccess();
  flash(req, 'success', 'Passwort entfernt. Die Website verschickt und empfängt keine E-Mails mehr.');
  res.redirect('/mitgliederbereich/admin/einstellungen#email');
});

router.post('/einstellungen', (req, res) => {
  const clubName = str(req.body.club_name, 120) || 'Alumni Academic Gateway';
  const raw = str(req.body.opening_balance, 30);
  const negative = raw.startsWith('-');
  const cents = raw === '' || /^-?0+([.,]0+)?$/.test(raw) ? 0 : parseAmount(negative ? raw.slice(1) : raw);
  const date = str(req.body.opening_balance_date, 10);
  const categories = str(req.body.categories, 2000)
    .split(',').map((c) => c.trim()).filter(Boolean).join(', ');

  if (cents === null) {
    flash(req, 'error', 'Ungültiger Anfangsbestand (Beispiel: 1250.00).');
    return res.redirect('/mitgliederbereich/admin/einstellungen');
  }
  if (date && !isIsoDate(date)) {
    flash(req, 'error', 'Ungültiges Datum.');
    return res.redirect('/mitgliederbereich/admin/einstellungen');
  }
  setSetting('club_name', clubName);
  setSetting('opening_balance_cents', negative ? -cents : cents);
  setSetting('opening_balance_date', date);
  setSetting('categories', categories);
  flash(req, 'success', 'Einstellungen gespeichert.');
  res.redirect('/mitgliederbereich/admin/einstellungen');
});

module.exports = router;
