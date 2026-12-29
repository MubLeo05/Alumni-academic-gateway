'use strict';
// Datensicherung von Hand. Die Website darf dabei laufen.
//   npm run backup                                    jetzt sichern (nach BACKUP_DIR, sonst data/sicherungen)
//   npm run backup -- zurueck <Sicherung.db> <Ordner>  neuen Datenordner aus einer Sicherung bauen (überschreibt nichts)
//   npm run backup -- umzug <Ordner>                   vollständigen Datenordner für einen anderen Server bereitstellen
const path = require('node:path');
const { runBackup, buildDataDir, exportForMove, BACKUP_DIR } = require('../src/backup');

const [cmd, a, b] = process.argv.slice(2);

async function main() {
  if (!cmd) {
    const error = await runBackup();
    if (error) throw new Error(error);
    console.log(`Gesichert nach ${BACKUP_DIR}`);
    console.log('Der Schlüssel des Passwort-Speichers (vault.key) ist absichtlich nicht dabei. Bewahre ihn getrennt auf.');
  } else if (cmd === 'zurueck' && a && b) {
    const file = path.resolve(a);
    buildDataDir(path.resolve(b), file, path.join(path.dirname(file), 'dateien'), null);
    console.log(`Neuer Datenordner: ${path.resolve(b)}`);
    console.log('Lege jetzt vault.key dazu (oder setze VAULT_KEY) und starte die Website mit DATA_DIR auf diesem Ordner.');
  } else if (cmd === 'umzug' && a) {
    const key = exportForMove(path.resolve(a));
    console.log(`Datenordner für den Umzug: ${path.resolve(a)}`);
    console.log(key ? 'Mit vault.key: Diesen Ordner nur verschlüsselt übertragen und nachher löschen.' : 'Ohne vault.key: Auf dem neuen Server muss derselbe VAULT_KEY gesetzt sein.');
  } else {
    throw new Error('Verwendung: npm run backup [-- zurueck <Sicherung.db> <Ordner> | -- umzug <Ordner>]');
  }
}
main().catch((err) => { console.error(err.message); process.exitCode = 1; });
