'use strict';
/*
 * Passwörter beim Login prüfen, ohne die Website aufzuhalten: Die Prüfung ist absichtlich rechenintensiv (bcrypt)
 * und läuft deshalb in einem eigenen Thread. Sind zu viele Prüfungen in der Warteschlange, wird abgelehnt.
 */
const { Worker, isMainThread, parentPort } = require('node:worker_threads');
const bcrypt = require('bcryptjs');

if (!isMainThread) {
  parentPort.on('message', ({ id, password, hash }) => {
    let ok = false;
    try { ok = bcrypt.compareSync(password, hash); } catch { /* ungültiger Hash: falsch */ }
    parentPort.postMessage({ id, ok });
  });
} else {
  const MAX_WAITING = 30;
  const waiting = new Map();
  let worker = null;
  let nextId = 1;

  const start = () => {
    const w = new Worker(__filename);
    w.unref();
    w.on('message', ({ id, ok }) => {
      const job = waiting.get(id);
      waiting.delete(id);
      if (job) job.resolve(ok);
    });
    // Thread ausgefallen: offene Prüfungen melden einen Fehler, die nächste startet einen neuen
    const failed = (err) => {
      if (worker !== w) return;
      worker = null;
      for (const job of waiting.values()) job.reject(err instanceof Error ? err : new Error('Passwortprüfung beendet'));
      waiting.clear();
    };
    w.on('error', failed);
    w.on('exit', failed);
    return w;
  };

  const isBusy = () => waiting.size >= MAX_WAITING;

  const checkPassword = (password, hash) => new Promise((resolve, reject) => {
    worker ||= start();
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, password, hash });
  });

  module.exports = { checkPassword, isBusy };
}
