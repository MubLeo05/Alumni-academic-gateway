# Alumni Academic Gateway

Interne Website für den Vorstand des Alumni-Vereins. Jedes Vorstandsmitglied hat ein eigenes Login.

## Funktionen

| Bereich | Was man machen kann |
|---|---|
| **Abstimmungen** | Abstimmung eröffnen (z.B. Abschlussbericht eines Events genehmigen), Dokument (PDF/Bild) anhängen, mit Ja / Nein / Enthaltung abstimmen, Stimme ändern solange offen, offene oder geheime Abstimmung, Resultat und fehlende Stimmen sehen |
| **Quittungen & Finanzen** | Quittung mit Foto/PDF einreichen, Rückerstattung beantragen, Kassier/in genehmigt oder lehnt ab, aktueller Kontostand, Einnahmen/Ausgaben, Auswertung nach Kategorie und Jahr, CSV-Export für Excel |
| **Events & Anwesenheit** | Events anlegen, Gästeliste erfassen (eine Person pro Zeile, optional mit E-Mail), Gäste am Eingang per Klick einchecken (auch auf dem Handy, mit Suche), Anwesenheitsliste als CSV |
| **Admin** | Benutzer anlegen, Rollen vergeben, Konten deaktivieren, Passwörter zurücksetzen, Vereinsname, Anfangsbestand und Kategorien einstellen, alles bearbeiten und löschen |

### Ämter und Rechte

Alle Vorstandsmitglieder stimmen ab, reichen Quittungen ein, erstellen Events und führen die Anwesenheit.
Jedes Amt kann nur von einem aktiven Konto besetzt sein. Zusätzliche Rechte:

| Amt | darf zusätzlich |
|---|---|
| **Präsidentin**, **Vize-Präsident** | alle Abstimmungen schliessen und wieder öffnen |
| **Eventverantwortlicher** | alle Events bearbeiten und löschen |
| **Quästor** | Quittungen genehmigen/ablehnen, Buchungen erfassen, Rückerstattungen markieren |
| **Mitgliederverantwortlicher** | – |

**Admin** ist unabhängig vom Amt ein Häkchen beim Benutzer und darf alles (Benutzer, Einstellungen, alles bearbeiten und löschen).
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

### Notfall: Admin-Passwort vergessen

```bash
npm run user -- list
npm run user -- reset-password l.muttersbach
```

## Daten & Sicherung

Alles liegt im Ordner `data/` (Datenbank `gateway.db` und hochgeladene Belege in `data/uploads/`).
Diesen Ordner regelmässig sichern. Er ist absichtlich nicht im Git-Repository.

## Online stellen

Die App ist ein normaler Node.js-Server und läuft z.B. auf einem kleinen VPS, bei Render, Railway oder Fly.io.
Wichtig:

- nur über **HTTPS** betreiben und `COOKIE_SECURE=true` sowie `TRUST_PROXY=1` setzen,
- einen **persistenten Speicher** für `DATA_DIR` verwenden, sonst gehen Daten und Belege bei einem Neustart verloren.

Weitere Einstellungen: siehe [`.env.example`](.env.example).

## Sicherheit

- Passwörter mit bcrypt gehasht, mind. 10 Zeichen, Startpasswort muss geändert werden
- Schutz vor Passwort-Raten (Sperre nach 8 Fehlversuchen für 15 Minuten)
- CSRF-Schutz für alle Formulare, Session-Cookies `HttpOnly` + `SameSite`
- Belege sind nur für eingeloggte Personen abrufbar; nur PDF und Bilder bis 10 MB
- Deaktivierte Konten werden sofort abgemeldet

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
```
