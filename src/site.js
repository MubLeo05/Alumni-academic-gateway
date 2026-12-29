'use strict';
// Inhalte der öffentlichen Vereinswebsite. Alle Texte kann der Admin unter Admin → Website ändern.
// Die Standardtexte sind bewusst neutral gehalten (Platzhalter), damit nichts Falsches über den Verein dasteht.
const crypto = require('node:crypto');
const { getSetting, setSetting } = require('./db');

// Frühere Standardtexte: Wurden sie unverändert gespeichert, gilt automatisch der neue
const OLD_DEFAULTS = { privacy_text: ['07809719fc7b733287b389df3c54e917ff27f17838bf98c59a734ea81ed62127'] };
const isOldDefault = (key, value) => (OLD_DEFAULTS[key] || []).includes(crypto.createHash('sha256').update(value).digest('hex'));

const BACKUP_DAYS = 14; // wie KEEP_DAYS in src/backup.js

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
  pillar_details: {
    label: 'Zusatztext zu den Punkten, erscheint beim Darüberfahren mit der Maus, am Handy beim Antippen (einer pro Zeile: «Titel: Text», gleicher Titel wie oben)',
    default: [
      'Vernetzen: Bei uns treffen sich Ehemalige aus verschiedenen Jahrgängen und bleiben auch nach dem Abschluss in Kontakt.',
      'Austauschen: Wie ist das Studium wirklich, und wie gelingt der Einstieg in den Beruf? Frag Leute, die es schon erlebt haben.',
      'Weitergeben: Was uns geholfen hat, geben wir an aktuelle Schülerinnen und Schüler weiter.',
    ].join('\n'),
    max: 1500, multiline: true,
  },
  about_text: {
    label: 'Text «Über den Verein»',
    default: 'Hier stellen wir uns bald ausführlicher vor: wer wir sind, was wir machen und wie du dabei sein kannst.',
    max: 6000, multiline: true,
  },
  membership_text: {
    label: 'Text «Mitglied werden»',
    default: [
      'Du hast die Academic Gateway besucht und möchtest mit Ehemaligen in Kontakt bleiben? Melde dich hier an.',
      '',
      'Über die Aufnahme entscheidet der Vorstand. Mitglied wirst du mit dem Eintrag ins Mitgliederverzeichnis, sobald ein allfälliger Mitgliederbeitrag bezahlt ist. Mitglied werden kannst du ab 16 Jahren. Bist du noch nicht 18, brauchen wir die Zustimmung deiner Eltern oder deiner gesetzlichen Vertretung.',
    ].join('\n'),
    max: 3000, multiline: true,
  },
  categories: {
    label: 'Mitgliederkategorien auf «Mitglied werden» (eine pro Zeile: «Titel: Text»)',
    default: [
      'Ordentliche Mitglieder: Du hast an der Academic Gateway einen Lehrgang (Matura, Berufsmaturität, Passerelle oder IB) bis zum Ende besucht und die Abschlussprüfungen abgelegt. Ob du bestanden hast, spielt keine Rolle.',
      'Assoziierte Mitglieder: Du stehst dem Verein nahe, zum Beispiel als aktuelle Schülerin oder aktueller Schüler. Ein Mitglied schlägt dich vor. Du kannst an allen Anlässen teilnehmen, hast aber kein Stimmrecht.',
      'Ausserordentliche Mitglieder: Du hast in besonderem Mass zum Erfolg des Vereins beigetragen, zum Beispiel als Förderin oder Förderer.',
    ].join('\n'),
    max: 2500, multiline: true,
  },
  facts: {
    label: 'Kurzinfos auf der Seite «Verein» (eine pro Zeile: «Titel: Text»)',
    default: [
      'Zweck: Wir pflegen den Austausch unter Ehemaligen der Academic Gateway und zwischen Ehemaligen und aktuellen Schülerinnen und Schülern.',
      'Rechtsform: Verein nach Art. 60 ff. ZGB mit Sitz in Zürich',
      'Unabhängig: Rechtlich und organisatorisch unabhängig von der Academic Gateway AG, politisch und konfessionell neutral',
      'Nicht gewinnorientiert: Der Vorstand arbeitet ehrenamtlich.',
      'Vereinsversammlung: Einmal im Jahr, in der Regel im März. Ordentliche und ausserordentliche Mitglieder haben je eine Stimme.',
    ].join('\n'),
    max: 2500, multiline: true,
  },
  contact_email: { label: 'Kontakt-E-Mail', default: '', max: 200, type: 'email' },
  contact_address: { label: 'Postadresse (optional)', default: '', max: 400, multiline: true },
  instagram_url: { label: 'Instagram-Link (optional)', default: '', max: 300, type: 'url' },
  hosting_text: {
    label: 'Hosting für die Datenschutzerklärung: Welcher Anbieter betreibt den Server, und in welchem Land liegen die Daten? (leer = nicht anzeigen)',
    default: '', max: 600, multiline: true,
  },
  privacy_text: {
    label: 'Datenschutzerklärung (Zeilen mit ## am Anfang werden Zwischentitel)',
    default: [
      '## Wer wir sind',
      'Verantwortlich für diese Website und die Bearbeitung der Daten ist der Verein «Alumni Academic Gateway» mit Sitz in Zürich (Verein nach Art. 60 ff. ZGB). Wir bearbeiten Personendaten nur für Vereinszwecke und nach dem Schweizer Datenschutzgesetz (DSG).',
      '',
      '## Mitgliedschaft',
      'Wenn du dich über «Mitglied werden» anmeldest, speichern wir die Angaben aus dem Formular: Name, E-Mail, ob du volljährig bist und, falls angegeben, Telefon, Lehrgang und Nachricht. Wir brauchen sie, um über die Aufnahme zu entscheiden und dich zu kontaktieren. Lehnen wir eine Anmeldung ab, löschen wir sie.',
      'Von Mitgliedern führen wir ein Mitgliederverzeichnis mit Name, Kontaktangaben, Mitgliederkategorie, Eintrittsdatum und bezahlten Mitgliederbeiträgen. Mitteilungen des Vereins, zum Beispiel die Einladung zur Vereinsversammlung, schicken wir an deine E-Mail-Adresse.',
      'Der Vorstand kann den Mitgliedern ein Verzeichnis mit Namen und Kontaktangaben zugänglich machen. Du kannst jederzeit verlangen, dass du darin nicht aufgeführt wirst.',
      '',
      '## Anlässe',
      'Wenn du dich zu einem Anlass anmeldest, speichern wir deinen Namen, deine E-Mail, deine Antworten auf Zusatzfragen (z.B. zum Essen), den Zeitpunkt der Anmeldung und den zugesagten Teilnahmebeitrag. Beim Anlass halten wir fest, wer anwesend war und wer bezahlt hat. Das brauchen wir, um den Anlass zu organisieren und abzurechnen.',
      'Meldest du dich ohne Login an, vergleichen wir deinen Namen mit der Mitgliederliste. Stimmt er überein, zeigen wir dem Mitglied in seinem Bereich den Anlass und den Namen, damit es die Anmeldung bestätigen kann.',
      'Finanziert die Schule einen Anlass, geben wir ihr die Teilnehmerliste nur bekannt, wenn wir dich bei der Anmeldung darüber informiert haben und du nicht widersprochen hast.',
      '',
      '## Wahlen und Abstimmungen',
      'Stimmst du als Mitglied online ab, speichern wir, dass du abgestimmt hast. Deine Stimme speichern wir getrennt davon ohne Namen. Kandidierst du für ein Amt, sehen die Mitglieder deinen Namen und deine Vorstellung.',
      '',
      '## Kontaktformular',
      'Wenn du uns schreibst, speichern wir deinen Namen, deine E-Mail und deine Nachricht, um dir zu antworten. Antworten wir dir per E-Mail, speichern wir auch die Antwort und was du darauf zurückschreibst. Die E-Mails laufen über den E-Mail-Anbieter des Vereins.',
      '',
      '## Fotos',
      'Auf der Website zeigen wir Fotos von unseren Anlässen. Bist du auf einem Foto zu sehen und möchtest das nicht, melde dich bei uns. Wir entfernen es dann. Aufnahmeort und andere versteckte Angaben löschen wir, bevor ein Foto online geht.',
      '',
      '## Wer deine Daten sieht',
      'Zugang haben die Mitglieder des Vorstands. Mitglieder sehen mit ihrem Login ihre eigenen Angaben und das, was oben beschrieben ist.',
      'Die Schule unterstützt Anlässe des Vereins finanziell und hat dafür ein eigenes Login, nur zum Lesen. Sie sieht geplante Anlässe, ihre Budgets und freigegebene Abrechnungen. In den Abrechnungen stehen die Namen der Personen, die etwas bezahlt haben, mit den Quittungen. Mitgliederliste, Gästelisten, Nachrichten und Wahlen sieht sie über dieses Login nicht.',
      'An andere geben wir Daten nur weiter, wenn du einverstanden bist, wenn ein Gesetz es verlangt oder wenn unsere Statuten es vorsehen, zum Beispiel bei den Teilnehmerlisten oben oder wenn nach einem schweren Verstoss an einem Anlass eine Absprache mit der Schule nötig ist.',
      '',
      '## Cookies und Technik',
      'Auf Seiten mit einem Formular und im Mitgliederbereich setzt die Website ein technisch notwendiges Cookie (Sitzung), damit Formulare sicher abgeschickt werden können und das Login funktioniert. Es läuft 12 Stunden nach dem letzten Besuch ab. Es gibt keine Werbe- oder Analyse-Cookies. Zum Schutz vor Missbrauch merkt sich die Website bei Formularen und beim Login die IP-Adresse, höchstens gut eine Stunde lang und ohne sie zu speichern.',
      '',
      '## Wie lange wir Daten aufbewahren',
      `Wir bewahren Daten nur so lange auf, wie wir sie für den jeweiligen Zweck brauchen. Unterlagen der Buchhaltung bewahren wir so lange auf, wie es das Gesetz verlangt. In den Sicherungskopien sind gelöschte Daten noch höchstens ${BACKUP_DAYS} Tage enthalten.`,
      '',
      '## Deine Rechte',
      'Du kannst jederzeit Auskunft über deine Daten verlangen, sie berichtigen oder löschen lassen und der Bearbeitung widersprechen. Schreib uns dazu über das Kontaktformular. Du kannst dich auch an den Eidgenössischen Datenschutz- und Öffentlichkeitsbeauftragten (EDÖB) wenden.',
      '',
      'Stand: 29. Dezember 2026',
    ].join('\n'),
    max: 15000, multiline: true,
  },
};

const FLAGS = {
  show_board: { label: 'Vorstand (Namen, Ämter, Abschluss und Tätigkeit) auf der Seite «Verein» zeigen', default: '0' },
  show_fee: { label: 'Mitgliederbeitrag der aktuellen Periode bei «Mitglied werden» zeigen', default: '1' },
};

/** «Titel: Text» pro Zeile -> [{ title, text }] (höchstens max) */
function parsePillars(text, max = 6) {
  return text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, max).map((l) => {
    const i = l.indexOf(':');
    return i < 0 ? { title: l, text: '' } : { title: l.slice(0, i).trim(), text: l.slice(i + 1).trim() };
  });
}

/** Punkte der Startseite, ergänzt um den Zusatztext mit demselben Titel (detail, sonst leer) */
function homePillars(site) {
  const key = (p) => p.title.toLowerCase();
  const details = new Map(parsePillars(site.pillar_details).map((p) => [key(p), p.text]));
  return parsePillars(site.pillars).map((p) => ({ ...p, detail: details.get(key(p)) || '' }));
}

/** Einfacher Text mit «## Zwischentitel» -> [{ title, text }] */
function parseSections(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (line.startsWith('## ')) out.push({ title: line.slice(3).trim(), lines: [] });
    else { if (!out.length) out.push({ title: '', lines: [] }); out[out.length - 1].lines.push(line); }
  }
  return out.map((s) => ({ title: s.title, text: s.lines.join('\n').trim() })).filter((s) => s.title || s.text);
}

function siteContent() {
  const c = {};
  for (const [k, f] of Object.entries(FIELDS)) {
    const value = getSetting(`site_${k}`, f.default);
    c[k] = isOldDefault(k, value) ? f.default : value;
  }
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

module.exports = { parsePillars, homePillars, parseSections, FIELDS, FLAGS, siteContent, saveSiteContent };
