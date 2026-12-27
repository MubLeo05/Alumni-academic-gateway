'use strict';
/*
 * Vorübergehender Tunnel für die Testphase: Dieser Computer ist der Server, Cloudflare gibt eine öffentliche
 * HTTPS-Adresse dazu.   Start: npm run tunnel   Stopp: Ctrl + C (danach ist die Adresse sofort tot)
 *
 * Startet auch die Website, falls sie noch nicht läuft. Bei jedem Start gibt es eine neue Adresse.
 */
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const { spawn } = require('node:child_process');
const bcrypt = require('bcryptjs');
const { db, getSetting } = require('../src/db');

const PORT = Number(process.env.PORT) || 3000;
const LOCAL = `http://127.0.0.1:${PORT}`;
const LOCAL_EXE = path.join(__dirname, '..', 'tools', 'cloudflared.exe');
const CLOUDFLARED = fs.existsSync(LOCAL_EXE) ? LOCAL_EXE : 'cloudflared';

// Leicht zu erratende Passwörter: damit darf die Website nicht ins Internet.
function weakAccounts() {
  const base = ['alumni', 'alumni123', 'alumni2026', 'alumni2027', 'gateway', 'passwort', 'password', 'admin', '123456', '12345678', '1234567890'];
  return db
    .prepare('SELECT username, display_name, password_hash FROM users WHERE active = 1')
    .all()
    .filter((u) => [...base, u.username, ...u.display_name.toLowerCase().split(/\s+/)].some((p) => bcrypt.compareSync(p, u.password_hash)));
}

async function isUp() {
  try {
    const r = await fetch(`${LOCAL}/mitgliederbereich/login`, { signal: AbortSignal.timeout(2000) });
    return r.ok && (await r.text()).includes('Alumni Academic Gateway');
  } catch {
    return false;
  }
}

/**
 * Fragt direkt beim Cloudflare-Server nach, bis die Adresse antwortet. Bewusst nicht über den neuen Namen:
 * Wer ihn zu früh nachschlägt, merkt sich «gibt es nicht» und findet die Website danach länger nicht.
 */
async function announceWhenReachable(host) {
  const started = Date.now();
  const probe = () => new Promise((resolve) => {
    const req = https.get(
      { host: 'api.trycloudflare.com', servername: host, headers: { host }, path: '/mitgliederbereich/login', timeout: 6000 },
      (r) => { r.resume(); resolve(r.statusCode === 200); }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
  while (!(await probe())) {
    if (Date.now() - started > 5 * 60 * 1000) {
      console.error('Die Adresse antwortet nach 5 Minuten noch nicht. Bitte mit Ctrl + C beenden und neu starten.');
      return;
    }
    await new Promise((r) => setTimeout(r, 4000));
  }
  console.log('\n========================================================');
  console.log(' Die Website ist jetzt öffentlich erreichbar:');
  console.log(`   https://${host}`);
  console.log(' Beenden mit Ctrl + C. Der Laptop muss an und online bleiben.');
  if (getSetting('test_phase', '0') === '1') console.log(' Hinweis: Die Testphase ist eingeschaltet (Admin kann als andere bearbeiten und Abstimmungen löschen).');
  console.log('========================================================\n');
}

async function main() {
  console.log('Prüfe Passwörter (dauert ein paar Sekunden) …');
  const weak = weakAccounts();
  if (weak.length) {
    console.error('\nTunnel NICHT gestartet: Diese Konten haben ein leicht zu erratendes Passwort:');
    weak.forEach((u) => console.error(`  - ${u.display_name} (${u.username})`));
    console.error(`\nBitte zuerst anmelden und unter «Mein Konto» ändern: http://localhost:${PORT}/mitgliederbereich/konto\n`);
    process.exit(1);
  }

  let server = null;
  if (!(await isUp())) {
    server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { stdio: 'inherit' });
    for (let i = 0; i < 20 && !(await isUp()); i++) await new Promise((r) => setTimeout(r, 500));
    if (!(await isUp())) {
      console.error(`Die Website konnte auf Port ${PORT} nicht gestartet werden.`);
      server.kill();
      process.exit(1);
    }
  }

  let tunnel = null;
  let stopping = false;
  const stop = (code) => {
    if (stopping) return;
    stopping = true;
    if (tunnel) tunnel.kill();
    if (server) server.kill();
    console.log('Tunnel beendet. Die Website ist nicht mehr öffentlich erreichbar.');
    process.exit(code);
  };
  process.on('SIGINT', () => stop(0));
  process.on('SIGTERM', () => stop(0));

  // Cloudflare vergibt die Gratis-Adresse nicht immer beim ersten Mal: nach 20 Sekunden neu versuchen.
  const MAX_TRIES = 3;
  const connect = (attempt) => {
    console.log(`Hole eine Adresse bei Cloudflare (Versuch ${attempt} von ${MAX_TRIES}) …`);
    const child = spawn(CLOUDFLARED, ['tunnel', '--no-autoupdate', '--url', LOCAL], { stdio: ['ignore', 'pipe', 'pipe'] });
    tunnel = child;
    let log = '';
    let url = null;
    let over = false;
    const giveUp = () => {
      if (over || url || stopping) return;
      over = true;
      clearTimeout(timer);
      child.kill();
      if (attempt < MAX_TRIES) return connect(attempt + 1);
      console.error('Cloudflare hat keine Adresse geliefert. Bitte in ein paar Minuten nochmals versuchen. Letzte Meldungen:');
      console.error(log.split('\n').slice(-8).join('\n'));
      stop(1);
    };
    const timer = setTimeout(giveUp, 20000);
    const onOutput = (chunk) => {
      if (url || over) return;
      log += chunk;
      const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(log);
      if (!m) return;
      url = m[0];
      clearTimeout(timer);
      console.log(`Adresse erhalten: ${url}\nBitte noch nicht öffnen: Cloudflare schaltet sie erst frei, das dauert meist 1 bis 3 Minuten …`);
      announceWhenReachable(new URL(url).hostname);
    };
    child.stdout.on('data', onOutput);
    child.stderr.on('data', onOutput);
    child.on('error', (e) => {
      console.error(e.code === 'ENOENT' ? 'cloudflared fehlt (tools/cloudflared.exe oder installiert).' : e.message);
      stop(1);
    });
    child.on('exit', () => (url ? stop(1) : giveUp()));
  };
  connect(1);
}

main();
