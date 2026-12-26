'use strict';
// Öffentliche Seiten zum Anschauen in einen Ordner schreiben, ohne etwas hochzuladen. Die Website muss dafür laufen.
//   npm run pages -- <Ordner> [Adresse, sonst http://127.0.0.1:3000]
const path = require('node:path');
const { exportTo } = require('../src/pages');

const [dir, from = 'http://127.0.0.1:3000'] = process.argv.slice(2);
if (!dir) {
  console.error('Bitte einen Ordner angeben: npm run pages -- <Ordner>');
  process.exit(1);
}
exportTo(path.resolve(dir), new URL(from).origin).then(
  (files) => console.log(`${files.length} Dateien geschrieben nach ${path.resolve(dir)}:\n${files.join('\n')}`),
  (err) => { console.error(`Hat nicht geklappt: ${err.message}`); process.exit(1); }
);
