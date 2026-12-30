'use strict';
// Passwort vergessen, direkt an dem Computer, auf dem die Website läuft: öffnet im Browser die Seite, auf der man ein neues setzt.
//   npm run passwort                    (Admin-Konto)
//   npm run passwort -- <benutzername>  (anderes Konto)
// Unter Windows genügt ein Doppelklick auf «Passwort zuruecksetzen.cmd».
// Absichtlich kein Knopf auf der Website: So kann das nur, wer Zugriff auf den Projektordner hat.
const { spawn } = require('node:child_process');
const readline = require('node:readline/promises');
const { db } = require('../src/db');
const { createToken } = require('../src/password-reset');
const { PUBLIC_URL } = require('../src/online');

const ORIGIN = `http://localhost:${Number(process.env.PORT) || 3000}`;

function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
  child.on('error', () => {}); // dann hilft die ausgegebene Adresse
  child.unref();
}

async function main() {
  const name = process.argv[2];
  const users = name
    ? db.prepare('SELECT id, username FROM users WHERE active = 1 AND username = ?').all(name)
    : db.prepare("SELECT id, username FROM users WHERE active = 1 AND role = 'admin' ORDER BY username").all();
  if (!users.length) throw new Error(name ? `Es gibt kein aktives Konto «${name}».` : 'Es gibt kein aktives Admin-Konto.');
  let [user] = users;
  if (users.length > 1) {
    const names = users.map((u) => u.username).join(', ');
    if (!process.stdin.isTTY) throw new Error(`Es gibt mehrere Admin-Konten (${names}). Bitte eines angeben: npm run passwort -- <benutzername>`);
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await rl.question(`Es gibt mehrere Admin-Konten: ${names}\nFür welches willst du ein neues Passwort? `)).trim().toLowerCase();
    rl.close();
    user = users.find((u) => u.username.toLowerCase() === answer);
    if (!user) throw new Error('Dieses Konto steht nicht in der Liste. Bitte nochmals versuchen.');
  }

  const running = await fetch(`${ORIGIN}/gesund`, { signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false);
  if (!running) throw new Error(`Die Website läuft nicht unter ${ORIGIN}. Bitte zuerst starten (npm start) und dann nochmals versuchen.`);

  const url = `${PUBLIC_URL || ORIGIN}/mitgliederbereich/passwort-neu?schluessel=${createToken(user.id)}`;
  console.log(`Neues Passwort für «${user.username}»: Die Seite öffnet sich im Browser.`);
  console.log(`Falls nicht, diese Adresse öffnen (gilt eine Stunde und nur einmal, nicht weitergeben):\n${url}`);
  if (process.env.NO_BROWSER !== '1') openBrowser(url);
}

main().catch((err) => { console.error(err.message); process.exitCode = 1; });
