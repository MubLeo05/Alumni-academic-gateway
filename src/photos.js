'use strict';
// Fotos der öffentlichen Website. Die Bilder liegen in data/fotos und damit bewusst NICHT im
// (öffentlichen) Git-Repository, weil darauf Personen zu erkennen sind.
const path = require('node:path');
const fs = require('node:fs');
const { db, tx, DATA_DIR } = require('./db');
const { removeFile } = require('./helpers');

const PHOTO_DIR = path.join(DATA_DIR, 'fotos');
fs.mkdirSync(PHOTO_DIR, { recursive: true });

const allPhotos = () => db.prepare('SELECT * FROM site_photos ORDER BY position, id').all();
const heroPhoto = () => db.prepare('SELECT * FROM site_photos WHERE is_hero = 1').get() || null;
const galleryPhotos = () => allPhotos().filter((p) => !p.is_hero);

/** Startbild festlegen; ohne gültige id gibt es kein Startbild (dann erscheint das Logo). */
function setHero(id) {
  tx(() => {
    db.exec('UPDATE site_photos SET is_hero = 0');
    db.prepare('UPDATE site_photos SET is_hero = 1 WHERE id = ?').run(id);
  });
}

/** Entfernt das Foto von der Website und löscht die Datei. */
function deletePhoto(id) {
  const p = db.prepare('SELECT * FROM site_photos WHERE id = ?').get(id);
  if (!p) return false;
  db.prepare('DELETE FROM site_photos WHERE id = ?').run(id);
  removeFile(path.join(PHOTO_DIR, p.filename));
  return true;
}

/** Liefert nur Bilder aus, die auch wirklich auf der Website sind. */
function sendPhoto(req, res) {
  const p = db.prepare('SELECT filename FROM site_photos WHERE filename = ?').get(String(req.params.name));
  if (!p) return res.status(404).end();
  return res.sendFile(p.filename, { root: PHOTO_DIR, maxAge: '1h' }, (err) => {
    if (err && !res.headersSent) res.status(404).end();
  });
}

module.exports = { PHOTO_DIR, allPhotos, heroPhoto, galleryPhotos, setHero, deletePhoto, sendPhoto };
