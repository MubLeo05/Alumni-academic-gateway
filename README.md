# Alumni Academic Gateway

Website des Alumni-Vereins: eine **öffentliche Vereinswebsite** (`/`) und der **Mitgliederbereich** mit Login. Alle seine Seiten liegen unter `/mitgliederbereich/`, z.B. `/mitgliederbereich/events`. Die früheren Adressen (z.B. `/events`) leiten dorthin weiter.

## Öffentliche Website

| Seite | Inhalt |
|---|---|
| `/` | Startseite mit Einleitung und den nächsten Anlässen |
| `/verein` | Über den Verein, optional der Vorstand mit Ämtern, Abschluss und aktueller Tätigkeit |
| `/verein/fotos` | Alle allgemeinen Fotos; auf «Verein» stehen nur drei davon |
| `/anlaesse` | Anlässe, die beim Event als «öffentlich» markiert sind (eigener öffentlicher Text, die interne Beschreibung bleibt intern) |
| `/anlaesse/:id` | Rückblick auf einen vergangenen Anlass (Text und Fotos), auf der Event-Seite im Mitgliederbereich erfasst |
| `/anlaesse/:id/anmelden` | Verbindliche Anmeldung zu einem Anlass (Name, E-Mail und Zusage zum Teilnahmebeitrag); landet in der Gästeliste. Pro Event unter «Bearbeiten» einschaltbar, mit Anmeldefrist, eigene Zusatzfragen auf der Event-Seite |
| `/kontakt` | Kontaktformular; Nachrichten erscheinen im Mitgliederbereich unter «Nachrichten» |
| `/mitgliederbereich/wahlen` | Geheime Wahlen und Abstimmungen der Mitglieder nach den Statuten (Art. 14, 15, 17), mit Login |
| `/mitglied-werden` | Anmeldeformular; Anmeldungen erscheinen im Mitgliederbereich unter Mitglieder und können übernommen oder abgelehnt werden |
| `/kontakt`, `/impressum`, `/datenschutz` | Kontaktangaben, Impressum und Datenschutzerklärung |

Alle Texte bearbeitet der Admin unter **Admin → Öffentliche Website**.

Dort trägt er auch Abschluss, Jahr und aktuelle Tätigkeit des Vorstands ein, lädt die Fotos hoch und wählt den Ausschnitt (verschieben und vergrössern). Öffentlich ist nur der Ausschnitt; das ganze Foto bleibt in `data/fotos` und ist nur für den Vorstand abrufbar, damit der Ausschnitt später änderbar bleibt.

## Mitgliederbereich

Jedes Vorstandsmitglied hat ein eigenes Login.

## Funktionen

| Bereich | Was man machen kann |
|---|---|
| **Abstimmungen** | Abstimmung eröffnen (z.B. Abschlussbericht eines Events genehmigen), Dokument (PDF/Bild) anhängen, mit Ja / Nein / Enthaltung abstimmen, Stimme ändern solange offen, offene oder geheime Abstimmung, Resultat und fehlende Stimmen sehen |
| **Quittungen & Finanzen** | Quittung mit Foto/PDF einreichen, Rückerstattung beantragen, Quästor genehmigt oder lehnt ab, zuoberst was man selbst noch zurückbekommt und der Stand des aktuellen Events, Kontostand, Einnahmen/Ausgaben, Auswertung nach Kategorie und Jahr, CSV-Export für Excel. Admin und Quästor können jede Buchung vollständig bearbeiten (Betrag, Status, wer sie eingereicht hat …) |
| **Budgets der Schule** | Budget pro Event oder pro Semester (HS/FS) erfassen, Überweisung der Schule verbuchen, Ausgaben dem Budget zuordnen (Ausgaben zu einem Event mit Budget automatisch), jederzeit sehen, wie viel noch verfügbar ist |
| **Mitglieder & Beiträge** | Mitgliederliste mit Vorname, Nachname, Telefon und E-Mail (einzeln oder als Liste aus Excel einfügen), Beitragsperioden (z.B. «2026/27») mit Betrag anlegen, bezahlte Mitgliederbeiträge abhaken |
| **Events & Anwesenheit** | Events mit Teilnahmebeitrag anlegen, Gästeliste erfassen, Gäste am Eingang per Klick einchecken und Beitrag als bezahlt markieren (auch auf dem Handy, mit Suche), Anwesenheitsliste als CSV, **Dateiablage** pro Event (Flyer, Präsentationen, Fotos … mehrere Dateien auf einmal) |
| **Event-Abrechnung** | Nach dem Event: abschliessen → Freigabe durch Präsidium **und** Quästor → Quästor überweist → jede Person bestätigt den Erhalt mit einem Häkchen |
| **Passwort-Speicher** | Zugangsdaten für gemeinsame Konten (Instagram usw.), verschlüsselt gespeichert, nur nach erneuter Passworteingabe sichtbar, jedes Anzeigen wird protokolliert |
| **Nachrichten** | Nachrichten aus dem Kontaktformular lesen und direkt per E-Mail beantworten (sobald der Versand eingerichtet ist), der ganze Verlauf bleibt bei der Nachricht gespeichert |
| **Admin** | **Konto wechseln ohne Ab- und Anmelden** (nur unter Admin → Benutzer, Knopf «Konto wechseln», und immer vom eigenen Konto aus; «Ansicht als …»: nur lesen; in der **Testphase** kann der Admin im Namen der anderen Person auch bearbeiten sowie Wahlen und Abstimmungen löschen. Das Ende der Testphase unter Admin → Einstellungen ist endgültig), Benutzer nach Art filtern und nach Art oder Name sortieren, Benutzer anlegen, Ämter und Admin-Recht vergeben, Konten deaktivieren, Passwörter zurücksetzen, Vereinsname, Anfangsbestand und Kategorien einstellen, alles bearbeiten und löschen |

**Teilnahmebeiträge** werden erst dem Konto gutgeschrieben, wenn die Präsidentin oder der Vize-Präsident sie genehmigt (ändert sich der Betrag, braucht es eine neue Genehmigung).

Bezahlte Mitglieder- und Teilnahmebeiträge erscheinen automatisch als **eine Sammelbuchung** pro Beitragsperiode bzw. pro Event
in den Finanzen. Deren Betrag wird aus den abgehakten Zahlungen berechnet und ändert sich mit.

### Wer bezahlt eine Ausgabe?

| Zahlungsart | Wirkung |
|---|---|
| **Privat ausgelegt** | Die Person bekommt das Geld zurück – entweder vom **Verein** oder von der **Schule**; das legt **wer die Quittung genehmigt** fest (dann nicht im Kontostand und nicht in der Event-Abrechnung). Der Quästor markiert «überwiesen». Bei Event-Quittungen geht das direkt nur, wenn das Präsidium (Präsidentin, Vize oder Admin) sie genehmigt hat – sonst läuft es über die Event-Abrechnung |
| **Rechnung – Schule zahlt direkt** | Belastet das Budget der Schule, aber **nicht** das Vereinskonto. Quästor markiert, sobald die Schule bezahlt hat |
| **Vereinskonto** | Direkt vom Vereinskonto bezahlt |

### Event-Abrechnung

1. **Abschliessen** (Präsidentin oder Admin) – geht erst, wenn alle Quittungen des Events geprüft sind. Pro Person wird zusammengezählt, was sie privat ausgelegt hat.
2. **Freigabe** durch das Präsidium (Präsidentin oder Vize-Präsident) **und** durch den Quästor. Dieselbe Person kann nicht beide Freigaben geben. Wer freigibt, unterschreibt dabei mit dem Finger oder der Maus. Ändert sich danach etwas an der Abrechnung, verfallen beide Freigaben, und die Schule sieht sie erst nach einer neuen Freigabe wieder.
3. **Überweisen**: Der Quästor markiert pro Person «überwiesen».
4. **Erhalt bestätigen**: Jede Person hakt selbst ab, dass sie das Geld bekommen hat (auch direkt auf der Startseite).

**Gesperrt nach dem Abschluss:** Auslagen, die der Verein in dieser Abrechnung zurückzahlt, kann man nicht mehr ablehnen, löschen oder einem anderen Event zuordnen, und Betrag, Person und Zahlungsart bleiben fest. Sonst würde zu viel oder zu wenig überwiesen. Für eine Korrektur zuerst das Event wieder öffnen.

**Wieder öffnen:** Präsidentin oder Admin, solange noch nichts überwiesen wurde. Danach nur noch der Admin – schon überwiesene Beträge bleiben vermerkt und werden beim nächsten Abschluss nicht nochmals ausbezahlt.

**Unterschriften:** Name, Amt, Zeit und Unterschrift stehen unten in der Schlussabrechnung. Wird danach eine Zahl oder Position geändert, gelten die Unterschriften nicht mehr und verschwinden aus der Abrechnung, bis nochmals unterschrieben wird. Beim Wiederöffnen werden sie gelöscht. In der «Ansicht als …» kann niemand für andere unterschreiben. Rechtlich ist das eine einfache elektronische Signatur, keine qualifizierte.

### Mitglieder-Konten

Auch normale Vereinsmitglieder können ein Login bekommen (Admin → Benutzer → «+ Mitglieder-Konto»). Damit können sie nur
eigene Quittungen einreichen, deren Stand sehen und den Erhalt ihrer Rückerstattung bestätigen. Alles andere ist gesperrt.

### Schul-Login

Die Schule kann ein eigenes Login bekommen (Admin → Benutzer → «+ Schul-Login»). Es ist nur zum Lesen und zeigt unter `/mitgliederbereich/schule`:

- **Events in Planung**: Name, Datum, Ort und Budget (alle künftigen Events, auch nicht öffentliche)
- **Budgets der Schule**: Betrag, ausgegeben, in Prüfung, noch verfügbar (ohne die einzelnen Buchungen und ohne Notizen)
- **Schlussabrechnungen**: erst nach Abschluss und Freigabe durch Präsidium **und** Quästor. Zu jeder Position sieht die Schule, wer sie bezahlt hat, und kann die Quittung öffnen (nur bei freigegebenen Abrechnungen)

Alles andere ist gesperrt, auch Wahlen, Abstimmungen, Gästelisten, andere Belege, Mitglieder und Dokumente.

### Ämter und Rechte

Alle Vorstandsmitglieder stimmen ab, reichen Quittungen ein, erstellen Events, führen die Anwesenheit und erfassen Teilnahmebeiträge.
Ein Konto kann mehrere Ämter haben; jedes Amt kann aber nur von einem aktiven Konto besetzt sein. Zusätzliche Rechte:

| Amt | darf zusätzlich |
|---|---|
| **Präsidentin** | Events abschliessen (Abrechnung starten) |
| **Präsidentin**, **Vize-Präsident** | Teilnahmebeiträge genehmigen (gutschreiben), Quittungen genehmigen/ablehnen (nie die eigenen), alle Abstimmungen schliessen und wieder öffnen, Event-Abrechnungen freigeben (Präsidium) |
| **Eventverantwortlicher** | alle Events bearbeiten und löschen |
| **Quästor** | Quittungen genehmigen/ablehnen (nie die eigenen), Buchungen bearbeiten, Budgets erfassen, Rückerstattungen markieren, Mitgliederbeiträge erfassen |
| **Mitgliederverantwortlicher** | Mitgliederliste und Mitgliederbeiträge führen |

Niemand genehmigt seine eigene Quittung. Auch wer eine Quittung für jemand anderen erfasst oder Betrag, Beleg, Person oder Zahlungsart ändert, kann sie nicht selbst genehmigen. Es braucht immer eine zweite Person. Das gilt auch für den Admin (Ausstand nach Art. 21 der Statuten).

**Admin** ist unabhängig vom Amt ein Häkchen beim Benutzer und darf alles (Benutzer, Einstellungen, alles bearbeiten und löschen), ausser eigene Quittungen genehmigen.
Abstimmungen und Events kann zusätzlich die Person verwalten, die sie erstellt hat.

## Starten

Voraussetzung: [Node.js](https://nodejs.org) ab Version 22.13 (nutzt die eingebaute SQLite-Datenbank).

```bash
npm install
npm start
```

Danach im Browser <http://localhost:3000> öffnen.

Beim **ersten Start** wird automatisch das Admin-Konto `l.muttersbach` angelegt. Ohne `ADMIN_PASSWORD` wird ein Startpasswort **in der Konsole** angezeigt,
das beim ersten Login geändert werden muss. Mit `ADMIN_PASSWORD` gilt direkt dieses Passwort (es landet nur in der lokalen Datenbank, nie im Repository). Danach unter **Admin → Benutzer** die Konten für die
Vorstandsmitglieder anlegen; das Startpasswort jedes neuen Kontos wird einmalig angezeigt und muss beim ersten Login geändert werden.

### Admin-Passwort vergessen

Am Computer, auf dem die Website läuft: Doppelklick auf `Passwort zuruecksetzen.cmd` im Projektordner (oder `npm run passwort`).
Der Browser öffnet sich mit der Seite, auf der man direkt ein eigenes neues Passwort setzt. Der Link gilt eine Stunde und nur einmal.
Anderes Konto: `npm run passwort -- <benutzername>`. Weitere Befehle:

```bash
npm run user -- list
npm run user -- reset-password l.muttersbach
npm run user -- set-positions l.muttersbach vizepraesident,event
```

## E-Mail-Postfach

Unter **Admin → Einstellungen → E-Mail-Postfach** Server (SMTP und IMAP), Port, Benutzername und Passwort des Vereinspostfachs eintragen
und mit der Test-E-Mail prüfen. Das Passwort liegt verschlüsselt in der Datenbank (Schlüssel: `vault.key` bzw. `VAULT_KEY`).
Für das Postfach bei Hostpoint sind Server und Port vorausgefüllt. Ohne Passwort verschickt die Website nichts, und «Antworten» öffnet wie bisher das eigene E-Mail-Programm.

Schreibt eine Person auf eine Antwort zurück, erscheint das bei der Nachricht (Abruf alle 5 Minuten oder mit «Jetzt abrufen»), und eine
erledigte Nachricht wird wieder geöffnet. Die Website liest nur den Posteingang, verändert dort nichts und speichert nur E-Mails, die sich
auf eine Antwort von der Website beziehen. Anhänge und der Spam-Ordner bleiben im Postfach.

## Daten & Sicherung

Alles liegt im Ordner `data/`: Datenbank `gateway.db`, hochgeladene Belege und Event-Dateien in `data/uploads/`
und der Schlüssel des Passwort-Speichers `vault.key`. **Ohne `vault.key` (oder `VAULT_KEY`) lassen sich die gespeicherten Passwörter nicht mehr öffnen.**
Er ist absichtlich nicht im Git-Repository.

Die Website sichert Datenbank, Belege und Fotos einmal pro Tag nach `data/sicherungen` (oder `BACKUP_DIR`) und behält 14 Tage. `vault.key` ist nicht dabei und muss getrennt aufbewahrt werden.
**Nie nur `gateway.db` kopieren:** Neue Einträge stehen zuerst in `gateway.db-wal` und würden fehlen. Von Hand sichern: `npm run backup`. Zurückspielen und umziehen: [`docs/ONLINE.md`](docs/ONLINE.md).

## Testphase: eigener Laptop als Server (Tunnel)

```bash
npm run tunnel
```

Gibt der Website vorübergehend eine öffentliche HTTPS-Adresse (`https://….trycloudflare.com`). Beenden mit Ctrl + C.

- Braucht [cloudflared](https://github.com/cloudflare/cloudflared/releases), installiert oder als `tools/cloudflared.exe`.
- Startet nicht, solange ein aktives Konto ein leicht zu erratendes Passwort hat.
- Der Laptop muss an und online sein. Bei jedem Start gibt es eine neue Adresse. Nur für Tests gedacht, nicht für den Dauerbetrieb.

## Öffentliche Seiten auf GitHub Pages

Unter **Admin → Öffentliche Website → Im Internet (GitHub Pages)** lassen sich die öffentlichen Seiten samt Fotos als Kopie ins Internet stellen.

- Die laufende Website ruft ihre eigenen Seiten **ohne Login** ab und lädt sie als Branch `gh-pages` hoch, danach alle 5 Minuten, falls sich etwas geändert hat. Der Branch enthält immer nur den neusten Stand.
- Einmalig auf GitHub: Settings → Pages → «Deploy from a branch» → `gh-pages`, Ordner `/ (root)`.
- Auf dem Computer braucht es Git und einen eingerichteten Zugang zum Repository. Ist die Website ausgeschaltet, bleibt die letzte Fassung online.
- Login und Mitgliederbereich gibt es dort nicht. Statt der Formulare (Kontakt, Mitglied werden, Anmeldung zu Anlässen) öffnet sich eine vorbereitete E-Mail an die Kontakt-E-Mail.
- Die Animationen (`public/motion.js`, `public/motion.css`) laufen dort ebenfalls.
- Die Kopie holt verlinkte Seiten und ihre ersten Bilder im Voraus (`public/preload.js`), damit der Seitenwechsel schnell geht. Die laufende Website tut das nicht.
- Beim Teilen eines Links (z.B. WhatsApp) erscheint eine Vorschau mit Titel, Text und Foto. Falsche Adressen zeigen eine eigene Fehlerseite (`404.html`).
- Nach dem Umzug auf eine eigene Adresse: Website mit `PAGES_MOVED_TO=https://…` starten. Dann leitet jede Seite der Kopie auf dieselbe Seite der neuen Adresse weiter.
- Nur anschauen, ohne etwas hochzuladen (die Website muss laufen): `npm run pages -- <Ordner>`

## Online stellen

Die App ist ein normaler Node.js-Server und läuft z.B. auf einem kleinen VPS, bei Render, Railway oder Fly.io.
Schritt für Schritt: [`docs/ONLINE.md`](docs/ONLINE.md). Das Wichtigste:

- `PUBLIC_URL=https://…` setzen. Damit sind sichere Cookies, HTTPS und die Einstellungen für den Betrieb eingeschaltet,
- einen **persistenten Speicher** für `DATA_DIR` verwenden, sonst gehen Daten und Belege bei einem Neustart verloren,
- `npm run online-check` zeigt, was noch fehlt.

Weitere Einstellungen: siehe [`.env.example`](.env.example).

## Sicherheit

- Passwörter mit bcrypt gehasht, mind. 10 Zeichen und nicht leicht zu erraten, Startpasswort muss geändert werden
- Zweiter Schritt beim Login mit einer Code-App, freiwillig unter «Mein Konto». Handy verloren: `npm run user -- code-app-aus <benutzername>`
- «Passwort vergessen» per E-Mail, sobald `PUBLIC_URL` gesetzt und das Postfach eingerichtet ist
- Schutz vor Passwort-Raten (Sperre für 15 Minuten nach 8 Fehlversuchen pro Benutzername oder 40 pro Internetanschluss)
- Nach einem Passwortwechsel sind alle anderen Logins dieser Person beendet
- Seiten hinter dem Login werden nicht im Browser gespeichert. Läuft die Anmeldung während des Schreibens ab, geht es nach dem Login zurück zum Formular, und der getippte Text ist wieder da (nicht aber Passwörter und Dateien)
- Formulare schicken mit, welchen Stand man gesehen hat (Feld `seen`, siehe `stamp` in `src/helpers.js`): Hat jemand inzwischen etwas geändert, wird nichts still überschrieben, genehmigt oder unterschrieben
- Ein Event lässt sich erst abschliessen, wenn Quittungen geprüft und Teilnahmebeiträge genehmigt sind. Ein abgeschlossenes Event muss man vor dem Löschen wieder öffnen
- Mehrfach abgeschickte Formulare (Doppelklick) werden nur einmal ausgeführt (`src/once.js`)
- CSRF-Schutz für alle Formulare, Session-Cookies `HttpOnly` + `SameSite`
- Belege sind nur für eingeloggte Personen abrufbar; nur PDF und Bilder bis 10 MB
- Deaktivierte Konten werden sofort abgemeldet

## Tests

```bash
npm test
```

Prüft in wenigen Sekunden die wichtigsten Regeln: Quittungen und Event-Abrechnung (`test/geld.test.js`), Wahlen nach den Statuten (`test/wahlen.test.js`), Anmeldungen, Zugriffsrechte und die Kopie für GitHub Pages (`test/oeffentlich.test.js`), Betrieb im Internet, Datensicherung und Login (`test/betrieb.test.js`). Die Tests arbeiten mit erfundenen Daten in einem temporären Ordner und berühren `data/` nie. GitHub führt sie bei jeder Änderung automatisch aus.

## Aufbau

```
src/
  server.js          App, Sicherheit, Routen
  db.js              Datenbankschema (SQLite)
  middleware.js      Login, Rollen, CSRF, Datei-Upload
  routes/            auth, dashboard, polls, finance, events, admin
views/               EJS-Vorlagen
public/              CSS und JavaScript
scripts/user.js      Benutzer-Notfallwerkzeug
test/                automatische Tests
```
