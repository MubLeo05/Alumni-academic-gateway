'use strict';
// Inhalte der öffentlichen Vereinswebsite. Alle Texte kann der Admin unter Admin → Website ändern.
// Die Standardtexte sind bewusst neutral gehalten (Platzhalter), damit nichts Falsches über den Verein dasteht.
const { getSetting, setSetting } = require('./db');

const FIELDS = {
  hero_title: { label: 'Titel auf der Startseite', default: 'Alumni Academic Gateway', max: 120 },
  hero_text: {
    label: 'Einleitung auf der Startseite',
    default: 'Der Verein für Ehemalige der Academic Gateway in Zürich.',
    max: 600, multiline: true,
  },
  slogan: { label: 'Spruch auf der Startseite (leer = nicht anzeigen)', default: 'Docendo discimus. Und manchmal auch feiern.', max: 160 },
  pillars: {
    label: 'Punkte unter dem Spruch (einer pro Zeile: «Titel: Text»)',
    default: 'Vernetzen: Generationen vereinen\nAustauschen: Erfahrungen aus Studium und Beruf\nWeitergeben: Den Weg für die Nächsten ebnen',
    max: 1000, multiline: true,
  },
  about_text: {
    label: 'Text «Über den Verein»',
    default: 'Hier stellen wir uns bald ausführlicher vor: wer wir sind, was wir machen und wie du dabei sein kannst.',
    max: 6000, multiline: true,
  },
  membership_text: {
    label: 'Text «Mitglied werden»',
    default: 'Du hast die Academic Gateway besucht und möchtest mit Ehemaligen in Kontakt bleiben? Melde dich hier an – der Vorstand meldet sich danach bei dir.',
    max: 3000, multiline: true,
  },
  contact_email: { label: 'Kontakt-E-Mail', default: '', max: 200, type: 'email' },
  contact_address: { label: 'Postadresse (optional)', default: '', max: 400, multiline: true },
  instagram_url: { label: 'Instagram-Link (optional)', default: '', max: 300, type: 'url' },
  privacy_text: {
    label: 'Datenschutzerklärung',
    default: [
      'Diese Website wird vom Verein Alumni Academic Gateway betrieben.',
      '',
      'Wenn du dich über «Mitglied werden» anmeldest, speichern wir die Angaben aus dem Formular (Name, E-Mail, Telefon und deine Nachricht), um mit dir Kontakt aufzunehmen und deine Mitgliedschaft zu verwalten. Die Daten sehen nur Vorstandsmitglieder. Wir geben sie nicht an Dritte weiter.',
      '',
      'Wenn du dich zu einem Anlass anmeldest, speichern wir deinen Namen, deine E-Mail, deine Antworten auf Zusatzfragen (z.B. zum Essen), den Zeitpunkt der Anmeldung und den zugesagten Teilnahmebeitrag, um den Anlass zu organisieren und abzurechnen. Auch diese Daten sehen nur Vorstandsmitglieder.',
      '',
      'Wenn du uns über das Kontaktformular schreibst, speichern wir deinen Namen, deine E-Mail und deine Nachricht, um dir zu antworten.',
      '',
      'Die Website setzt ein technisch notwendiges Cookie (Sitzung), damit Formulare sicher abgeschickt werden können. Es gibt keine Werbe- oder Analyse-Cookies.',
      '',
      'Du kannst jederzeit Auskunft über deine Daten verlangen oder sie löschen lassen. Schreib uns dazu an die Kontakt-E-Mail.',
    ].join('\n'),
    max: 10000, multiline: true,
  },
};

const FLAGS = {
  show_board: { label: 'Vorstand (Namen und Ämter) auf der Seite «Verein» zeigen', default: '0' },
  show_fee: { label: 'Mitgliederbeitrag der aktuellen Periode bei «Mitglied werden» zeigen', default: '1' },
};

/** «Titel: Text» pro Zeile -> [{ title, text }] (höchstens 6) */
function parsePillars(text) {
  return text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 6).map((l) => {
    const i = l.indexOf(':');
    return i < 0 ? { title: l, text: '' } : { title: l.slice(0, i).trim(), text: l.slice(i + 1).trim() };
  });
}

function siteContent() {
  const c = {};
  for (const [k, f] of Object.entries(FIELDS)) c[k] = getSetting(`site_${k}`, f.default);
  for (const [k, f] of Object.entries(FLAGS)) c[k] = getSetting(`site_${k}`, f.default) === '1';
  return c;
}

/** Speichert die Felder aus dem Admin-Formular. Liefert eine Fehlermeldung oder null. */
function saveSiteContent(body) {
  const val = {};
  for (const [k, f] of Object.entries(FIELDS)) {
    const v = typeof body[k] === 'string' ? body[k].replace(/\r\n/g, '\n').trim().slice(0, f.max) : '';
    if (f.type === 'email' && v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return 'Die Kontakt-E-Mail ist ungültig.';
    if (f.type === 'url' && v && !/^https:\/\/[^\s"'<>]+$/.test(v)) return 'Links müssen mit https:// beginnen.';
    val[k] = v;
  }
  if (!val.hero_title) val.hero_title = FIELDS.hero_title.default;
  for (const [k, v] of Object.entries(val)) setSetting(`site_${k}`, v);
  for (const k of Object.keys(FLAGS)) setSetting(`site_${k}`, [].concat(body[k]).includes('1') ? '1' : '0');
  return null;
}

module.exports = { parsePillars, FIELDS, FLAGS, siteContent, saveSiteContent };
