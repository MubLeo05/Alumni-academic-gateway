'use strict';
// Die Website muss dafür laufen.
//   npm run pages -- <Ordner> [Adresse, sonst http://127.0.0.1:3000]   nur anschauen: Kopie in einen Ordner schreiben
//   npm run pages -- umleiten https://neue-adresse.ch                  Kopie auf GitHub durch Weiterleitungen ersetzen (nach dem Umzug)
const path = require('node:path');
const { exportTo, publishRedirect } = require('../src/pages');
const { readPublicUrl } = require('../src/online');

const [dir, second] = process.argv.slice(2);
const LOCAL = 'http://127.0.0.1:3000';
async function main() {
  if (!dir || (dir === 'umleiten' && !second)) throw new Error('Bitte einen Ordner angeben: npm run pages -- <Ordner>, oder: npm run pages -- umleiten https://neue-adresse.ch');
  if (dir === 'umleiten') {
    await publishRedirect(readPublicUrl(second), LOCAL);
    console.log(`Die Kopie auf GitHub leitet in ein paar Minuten auf ${second} weiter. Das automatische Hochladen ist ausgeschaltet.`);
    return;
  }
  const files = await exportTo(path.resolve(dir), new URL(second || LOCAL).origin);
  console.log(`${files.length} Dateien geschrieben nach ${path.resolve(dir)}:\n${files.join('\n')}`);
}
main().catch((err) => { console.error(`Hat nicht geklappt: ${err.message}`); process.exit(1); });
