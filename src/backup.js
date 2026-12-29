'use strict';
/*
 * Tägliche Datensicherung in BACKUP_DIR (sonst data/sicherungen):
 *   gateway-JJJJ-MM-TT.db   vollständige, geprüfte Kopie der Datenbank, ohne offene Logins
 *   dateien/uploads, dateien/fotos   Belege und Fotos; Gelöschtes verschwindet hier nach derselben Frist
 * Nicht enthalten ist der Schlüssel des Passwort-Speichers (vault.key): Zusammen mit der Datenbank wären alle Passwörter lesbar.
 * Eine Kopie von gateway.db allein genügt nie, weil neue Einträge zuerst in gateway.db-wal stehen. Deshalb VACUUM INTO.
 */
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { db, DATA_DIR } = require('./db');
const { today } = require('./helpers');

const BACKUP_DIR = path.resolve(process.env.BACKUP_DIR || path.join(DATA_DIR, 'sicherungen'));
const KEEP_DAYS = 14;
const FOLDERS = ['uploads', 'fotos'];
const NAME_RE = /^gateway-\d{4}-\d{2}-\d{2}\.db$/;

const state = { error: null };
let running = null;

const list = () => (fs.existsSync(BACKUP_DIR) ? fs.readdirSync(BACKUP_DIR).filter((f) => NAME_RE.test(f)).sort() : []);

/** Schreibt eine geprüfte Kopie der Datenbank nach target. */
function copyDatabase(target) {
  const temp = `${target}.neu`;
  fs.rmSync(temp, { force: true });
  db.prepare('VACUUM INTO ?').run(temp);
  const copy = new DatabaseSync(temp);
  try {
    copy.exec('PRAGMA secure_delete = ON; DELETE FROM sessions; DELETE FROM password_resets;');
    const result = copy.prepare('PRAGMA integrity_check').get().integrity_check;
    if (result !== 'ok') throw new Error(`Die Kopie ist beschädigt: ${result}`);
  } finally {
    copy.close();
  }
  fs.chmodSync(temp, 0o600);
  fs.renameSync(temp, target);
}

/** Neue Dateien kopieren. Als Änderungsdatum steht, wann es die Datei zuletzt gab: So lässt sich Gelöschtes später entfernen. */
async function mirror(folder, target) {
  const from = path.join(DATA_DIR, folder);
  await fs.promises.mkdir(target, { recursive: true });
  const now = new Date();
  for (const entry of fs.existsSync(from) ? await fs.promises.readdir(from, { withFileTypes: true }) : []) {
    if (!entry.isFile()) continue;
    const src = path.join(from, entry.name);
    const dst = path.join(target, entry.name);
    try {
      const size = (await fs.promises.stat(src)).size;
      const old = await fs.promises.stat(dst).catch(() => null);
      if (!old || old.size !== size) await fs.promises.copyFile(src, dst);
      await fs.promises.utimes(dst, now, now);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err; // inzwischen gelöscht
    }
  }
  for (const name of await fs.promises.readdir(target)) {
    const file = path.join(target, name);
    if (now - (await fs.promises.stat(file)).mtime > KEEP_DAYS * 24 * 3600 * 1000) await fs.promises.unlink(file);
  }
}

async function backup() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
  // Zuerst die Datenbank: Alles, was in ihr steht, ist danach auch bei den Dateien
  copyDatabase(path.join(BACKUP_DIR, `gateway-${today()}.db`));
  for (const f of FOLDERS) await mirror(f, path.join(BACKUP_DIR, 'dateien', f));
  for (const old of list().slice(0, -KEEP_DAYS)) fs.rmSync(path.join(BACKUP_DIR, old));
}

/** Sichert jetzt. Liefert null oder eine Fehlermeldung. Läuft nie doppelt. */
function runBackup() {
  running ||= backup()
    .then(() => { state.error = null; })
    .catch((err) => {
      console.error(`[Sicherung] fehlgeschlagen: ${err.message}`);
      state.error = err.code === 'ENOSPC' || /full/i.test(err.message) ? 'Der Speicherplatz ist voll.' : 'Die Datensicherung hat nicht geklappt. Details stehen im Protokoll des Servers.';
    })
    .then(() => { running = null; return state.error; });
  return running;
}

const lastBackup = () => (list().pop() || '').slice(8, 18) || null;
const backupState = () => ({ last: lastBackup(), error: state.error, days: KEEP_DAYS, dir: BACKUP_DIR });

/** Einmal pro Tag, geprüft kurz nach dem Start und danach stündlich */
function startBackups() {
  const due = () => { if (lastBackup() !== today()) runBackup(); };
  setTimeout(due, 30000).unref();
  setInterval(due, 60 * 60 * 1000).unref();
}

/**
 * Baut aus einer Sicherung einen vollständigen, neuen Datenordner. Überschreibt nie etwas.
 * dbFile: Sicherung der Datenbank; files: Ordner mit uploads und fotos; keyFile: vault.key oder null
 */
function buildDataDir(target, dbFile, files, keyFile) {
  if (fs.existsSync(target) && fs.readdirSync(target).length) throw new Error(`Der Ordner ${target} ist nicht leer. Bitte einen neuen angeben.`);
  if (!fs.existsSync(dbFile)) throw new Error(`Die Datei ${dbFile} gibt es nicht.`);
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  fs.copyFileSync(dbFile, path.join(target, 'gateway.db'));
  for (const f of FOLDERS) {
    fs.mkdirSync(path.join(target, f), { recursive: true });
    if (fs.existsSync(path.join(files, f))) fs.cpSync(path.join(files, f), path.join(target, f), { recursive: true });
  }
  if (keyFile) {
    fs.copyFileSync(keyFile, path.join(target, 'vault.key'));
    fs.chmodSync(path.join(target, 'vault.key'), 0o600);
  }
}

/** Datenordner für einen Umzug, mit Schlüssel und ohne alte Sicherungen oder Passwortlisten */
function exportForMove(target) {
  const temp = path.join(DATA_DIR, `umzug-${process.pid}.db`);
  const key = path.join(DATA_DIR, 'vault.key');
  try {
    copyDatabase(temp);
    buildDataDir(target, temp, DATA_DIR, fs.existsSync(key) ? key : null);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return fs.existsSync(path.join(target, 'vault.key'));
}

module.exports = { BACKUP_DIR, KEEP_DAYS, runBackup, startBackups, backupState, buildDataDir, exportForMove };
