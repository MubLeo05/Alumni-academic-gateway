'use strict';
// Fotos der öffentlichen Website: allgemeine Fotos (event_id NULL) und Fotos zu Rückblicken auf Events.
// Die Bilder liegen in data/fotos und damit bewusst NICHT im (öffentlichen) Git-Repository,
// weil darauf Personen zu erkennen sind.
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { db, tx, DATA_DIR } = require('./db');
const { removeFile, today } = require('./helpers');

const PHOTO_DIR = path.join(DATA_DIR, 'fotos');
fs.mkdirSync(PHOTO_DIR, { recursive: true });
const MAX_EVENT_PHOTOS = 30;
const MAX_PHOTO_BYTES = 4 * 1024 * 1024;

// ---------- Allgemeine Fotos ----------
const allPhotos = () => db.prepare('SELECT * FROM site_photos WHERE event_id IS NULL ORDER BY position, id').all();
const heroPhoto = () => allPhotos().find((p) => p.is_hero) || null;
const galleryPhotos = () => allPhotos().filter((p) => !p.is_hero);

/** Startbild festlegen; ohne gültige id gibt es kein Startbild (dann erscheint das Logo). */
function setHero(id) {
  tx(() => {
    db.exec('UPDATE site_photos SET is_hero = 0');
    db.prepare('UPDATE site_photos SET is_hero = 1 WHERE id = ? AND event_id IS NULL').run(id);
  });
}

/** Entfernt das Foto von der Website und löscht die Datei. eventId: null = allgemeines Foto. */
function deletePhoto(id, eventId = null) {
  const p = db.prepare('SELECT * FROM site_photos WHERE id = ? AND event_id IS ?').get(id, eventId);
  if (!p) return false;
  db.prepare('DELETE FROM site_photos WHERE id = ?').run(id);
  removeFile(path.join(PHOTO_DIR, p.filename));
  return true;
}

// ---------- Fotos zu einem Event (Rückblick) ----------
/** Das erste Foto ist das Titelbild. */
const eventPhotos = (eventId) => db.prepare('SELECT * FROM site_photos WHERE event_id = ? ORDER BY position, id').all(eventId);

/**
 * Entfernt versteckte Angaben (Aufnahmeort, Kamera, Vorschaubilder) aus einem JPEG.
 * Liefert null, wenn es kein gültiges JPEG ist.
 */
function stripJpeg(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  const out = [buf.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    if (marker === 0xff) { i++; continue; } // Füllbyte
    if (marker === 0xda) return Buffer.concat([...out, buf.subarray(i)]); // ab hier Bilddaten
    const len = buf.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > buf.length) return null;
    // Behalten: JFIF (E0), Farbprofil (E2 mit ICC_PROFILE), Adobe-Farbangabe (EE) und alle Bildtabellen
    const isIcc = marker === 0xe2 && buf.toString('latin1', i + 4, i + 15) === 'ICC_PROFILE';
    const isMeta = (marker >= 0xe1 && marker <= 0xef && marker !== 0xee && !isIcc) || marker === 0xfe;
    if (!isMeta) out.push(buf.subarray(i, i + 2 + len));
    i += 2 + len;
  }
  return null;
}

/** Übernimmt hochgeladene Dateien als Event-Fotos. Liefert { added, problems }. */
function addEventPhotos(event, files, userId) {
  const problems = [];
  let added = 0;
  let count = eventPhotos(event.id).length;
  const insert = db.prepare(
    `INSERT INTO site_photos (filename, alt, position, event_id, uploaded_by)
     VALUES (?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM site_photos WHERE event_id = ?), ?, ?)`
  );
  for (const f of files) {
    try {
      const clean = f.size <= MAX_PHOTO_BYTES ? stripJpeg(fs.readFileSync(f.path)) : null;
      if (count >= MAX_EVENT_PHOTOS) problems.push(`«${f.originalname}»: Es sind höchstens ${MAX_EVENT_PHOTOS} Fotos pro Event möglich.`);
      else if (!clean) problems.push(`«${f.originalname}» konnte nicht übernommen werden. Bitte lade ein normales Foto (JPG) hoch.`);
      else {
        const name = `e${event.id}-${crypto.randomBytes(8).toString('hex')}.jpg`;
        fs.writeFileSync(path.join(PHOTO_DIR, name), clean);
        insert.run(name, `Foto vom Anlass ${event.name}`.slice(0, 200), event.id, event.id, userId);
        added++;
        count++;
      }
    } finally {
      removeFile(f.path);
    }
  }
  return { added, problems };
}

function setCover(eventId, id) {
  db.prepare(
    'UPDATE site_photos SET position = (SELECT MIN(position) - 1 FROM site_photos WHERE event_id = ?) WHERE id = ? AND event_id = ?'
  ).run(eventId, id, eventId);
}

/** Dateien eines Events löschen (die Einträge verschwinden mit dem Event). */
const removeEventPhotoFiles = (photos) => photos.forEach((p) => removeFile(path.join(PHOTO_DIR, p.filename)));

/**
 * Liefert nur Bilder aus, die auf der Website sind. Fotos zu einem noch nicht veröffentlichten
 * Rückblick sieht nur der Vorstand.
 */
function sendPhoto(req, res) {
  const p = db.prepare(
    `SELECT p.filename, p.event_id, e.recap_published, e.date FROM site_photos p
     LEFT JOIN events e ON e.id = p.event_id WHERE p.filename = ?`
  ).get(String(req.params.name));
  const isPublic = p && (p.event_id === null || (p.recap_published && p.date <= today()));
  const isBoard = req.user && req.user.account_type === 'vorstand';
  if (!p || !(isPublic || isBoard)) return res.status(404).end();
  if (!isPublic) res.set('Cache-Control', 'private, no-store');
  return res.sendFile(p.filename, { root: PHOTO_DIR, ...(isPublic ? { maxAge: '1h' } : { cacheControl: false }) }, (err) => {
    if (err && !res.headersSent) res.status(404).end();
  });
}

module.exports = {
  PHOTO_DIR, MAX_EVENT_PHOTOS, allPhotos, heroPhoto, galleryPhotos, setHero, deletePhoto,
  eventPhotos, addEventPhotos, setCover, removeEventPhotoFiles, stripJpeg, sendPhoto,
};
