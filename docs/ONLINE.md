# Website online stellen

Gilt für jeden Anbieter. Nötig sind Node.js ab 22.13, ein Speicher, der Neustarts übersteht, und HTTPS.

## Einstellungen

Als Umgebungsvariablen setzen, die ganze Liste steht in [`.env.example`](../.env.example).

| Name | Wert |
|---|---|
| `PUBLIC_URL` | Adresse der Website, z.B. `https://www.beispiel.ch`. Schaltet alles für den Betrieb im Internet ein |
| `DATA_DIR` | Ordner mit den Daten, ausserhalb des Programmordners |
| `BACKUP_DIR` | Ordner für die Datensicherung, am besten auf einem anderen Laufwerk |
| `PORT` | gibt meistens der Anbieter vor |
| `HOST` | `127.0.0.1`, wenn der vorgeschaltete Server auf demselben Computer läuft |
| `TRUST_PROXY` | nur nötig, wenn mehr als ein Server davor steht (Anzahl) |

HTTPS übernimmt ein vorgeschalteter Server, beim Hosting meistens der des Anbieters. Er muss `X-Forwarded-Proto` und `X-Forwarded-For` mitschicken. Fehlt die erste Angabe, zeigt die Website «nur über … erreichbar» und schreibt den Grund ins Protokoll. Der Port der Website darf von aussen nicht direkt erreichbar sein (Firewall oder `HOST`).

## Neustart und Überwachung

- Die Website muss nach einem Absturz und nach einem Neustart des Servers von selbst wieder starten. Beispiel für Linux: [`deploy/alumni-gateway.service`](../deploy/alumni-gateway.service).
- Beim Beenden beantwortet sie laufende Anfragen noch, höchstens 10 Sekunden lang.
- `/gesund` antwortet mit `ok`, solange Website und Datenbank laufen. Einen Überwachungsdienst darauf einstellen, der bei einem Ausfall eine E-Mail schickt.

## Umzug

1. Beim Anbieter `PUBLIC_URL`, `DATA_DIR` und `BACKUP_DIR` setzen.
2. Alte Website beenden (Ctrl + C), damit niemand mehr etwas einträgt.
3. `npm run backup -- umzug <Ordner>` baut einen vollständigen Datenordner mit `vault.key`, ohne alte Sicherungen und ohne Listen mit Startpasswörtern.
4. Den Ordner verschlüsselt übertragen (z.B. SFTP) und auf dem Server als `DATA_DIR` verwenden. Kopien unterwegs löschen.
5. Auf dem Server `npm ci --omit=dev` und `npm start`. Fehlt der Schlüssel oder passt er nicht, startet die Website nicht und sagt, was zu tun ist.
6. `npm run online-check` ausführen. Login, ein Formular und einen gespeicherten Eintrag im Passwort-Speicher ausprobieren.
7. Gibt es noch eine Kopie auf GitHub Pages: auf dem alten Computer die Website einmal mit `PAGES_MOVED_TO=https://www.beispiel.ch` starten, warten, bis die Kopie weiterleitet, danach endgültig beenden. Sonst gibt es zwei Datenstände.

## Datensicherung

Jeden Tag automatisch, Stand unter Admin, Einstellungen. Der Schlüssel `vault.key` ist absichtlich nicht dabei und gehört an einen getrennten, sicheren Ort.

Zurückspielen (überschreibt nichts, sondern baut einen neuen Datenordner):

```bash
npm run backup -- zurueck <BACKUP_DIR>/gateway-JJJJ-MM-TT.db <neuer Ordner>
```

Danach `vault.key` in den neuen Ordner legen und die Website mit `DATA_DIR` auf diesem Ordner starten. Einmal vor dem Start üben. Logins sind in der Sicherung nicht enthalten, alle melden sich neu an.
