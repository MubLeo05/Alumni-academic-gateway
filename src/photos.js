'use strict';
// Fotos der öffentlichen Website: allgemeine Fotos (event_id NULL) und Fotos zu Rückblicken auf Events.
// Die Bilder liegen in data/fotos und damit bewusst NICHT im (öffentlichen) Git-Repository,
// weil darauf Personen zu erkennen sind.
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { db, tx, DATA_DIR } = require('./db');
const { removeFile, today } = require('./helpers');
const { siteContent } = require('./site');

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
const eventPhotos = (eventId) => db.prepare('SELECT * FROM site_photos WHERE event_id = ? AND is_teaser = 0 ORDER BY position, id').all(eventId);
/** Titelbild der Ankündigung (unabhängig vom Rückblick). */
const teaserPhoto = (eventId) => db.prepare('SELECT * FROM site_photos WHERE event_id = ? AND is_teaser = 1').get(eventId) || null;
const allEventPhotos = (eventId) => db.prepare('SELECT * FROM site_photos WHERE event_id = ?').all(eventId);

/**
 * Entfernt versteckte Angaben (Aufnahmeort, Kamera, Vorschaubilder) aus einem JPEG.
 * Liefert null, wenn es kein gültiges JPEG ist.
 */
function stripJpeg(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  const out = [buf.subarray(0, 2)];
  let i = 2;
  let seenScan = false;
  while (i + 2 <= buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    if (marker === 0xff) { i++; continue; } // Füllbyte
    if (marker === 0xd9) return Buffer.concat([...out, buf.subarray(i, i + 2)]); // Ende. Was danach kommt (z.B. ein zweites Bild), fällt weg
    if (i + 4 > buf.length) return null;
    const len = buf.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > buf.length) return null;
    // Behalten: JFIF (E0), Farbprofil (E2 mit ICC_PROFILE), Adobe-Farbangabe (EE) und alle Bildtabellen
    const isIcc = marker === 0xe2 && buf.toString('latin1', i + 4, i + 15) === 'ICC_PROFILE';
    const isMeta = (marker >= 0xe1 && marker <= 0xef && marker !== 0xee && !isIcc) || marker === 0xfe;
    const start = i;
    i += 2 + len;
    if (marker === 0xda) seenScan = true;
    // Nach SOS folgen Bilddaten bis zur nächsten echten Marke (nicht FF00, Füllbytes oder RST0 bis RST7)
    if (marker === 0xda) while (i < buf.length && !(buf[i] === 0xff && i + 1 < buf.length && buf[i + 1] !== 0 && buf[i + 1] !== 0xff && (buf[i + 1] & 0xf8) !== 0xd0)) i++;
    if (!isMeta) out.push(buf.subarray(start, i));
  }
  // Manchen Dateien fehlt die Endmarke, Browser zeigen sie trotzdem an
  return seenScan ? Buffer.concat([...out, Buffer.from([0xff, 0xd9])]) : null;
}

/** Übernimmt hochgeladene Dateien als Event-Fotos. Liefert { added, problems }. */
function addEventPhotos(event, files, userId, teaser = false) {
  const problems = [];
  let added = 0;
  let count = eventPhotos(event.id).length;
  const insert = db.prepare(
    `INSERT INTO site_photos (filename, alt, position, event_id, uploaded_by, is_teaser)
     VALUES (?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM site_photos WHERE event_id = ?), ?, ?, ?)`
  );
  for (const f of files) {
    try {
      const clean = f.size <= MAX_PHOTO_BYTES ? stripJpeg(fs.readFileSync(f.path)) : null;
      if (!teaser && count >= MAX_EVENT_PHOTOS) problems.push(`«${f.originalname}»: Es sind höchstens ${MAX_EVENT_PHOTOS} Fotos pro Event möglich.`);
      else if (!clean) problems.push(`«${f.originalname}» konnte nicht übernommen werden. Bitte lade ein normales Foto (JPG) hoch.`);
      else {
        const name = `e${event.id}-${crypto.randomBytes(8).toString('hex')}.jpg`;
        fs.writeFileSync(path.join(PHOTO_DIR, name), clean);
        insert.run(name, `${teaser ? 'Titelbild zum' : 'Foto vom'} Anlass ${event.name}`.slice(0, 200), event.id, event.id, userId, teaser ? 1 : 0);
        added++;
        count++;
      }
    } finally {
      removeFile(f.path);
    }
  }
  return { added, problems };
}

/** Setzt oder ersetzt das Titelbild der Ankündigung. Liefert eine Fehlermeldung oder null. */
function setTeaser(event, file, userId) {
  const old = teaserPhoto(event.id);
  const { added, problems } = addEventPhotos(event, [file], userId, true);
  if (!added) return problems[0];
  if (old) deletePhoto(old.id, event.id);
  return null;
}

function setCover(eventId, id) {
  db.prepare(
    'UPDATE site_photos SET position = (SELECT MIN(position) - 1 FROM site_photos WHERE event_id = ?) WHERE id = ? AND event_id = ? AND is_teaser = 0'
  ).run(eventId, id, eventId);
}

// ---------- Porträts für die Vorstandsliste ----------
const savePortraitFile = (userId, data) => {
  const name = `p${userId}-${crypto.randomBytes(8).toString('hex')}.jpg`;
  fs.writeFileSync(path.join(PHOTO_DIR, name), data);
  return name;
};

/** Ausschnitt aus dem Formular prüfen. Liefert ihn als Text für die Datenbank oder null. */
function parseCrop(value) {
  const n = String(value || '').split(' ').map(Number);
  return n.length === 3 && n.every((v) => v >= 0 && v <= 1) && n[2] > 0 ? n.join(' ') : null;
}

/**
 * Speichert ein Porträt. Liefert eine Fehlermeldung oder null.
 * files: zuerst das Bild für die Website, danach bei einem neuen Foto das ganze Foto, damit der Ausschnitt später änderbar bleibt.
 * source: Dateiname des bestehenden ganzen Fotos, wenn nur dessen Ausschnitt geändert wird.
 */
function setPortrait(user, files, { crop = null, source = null } = {}) {
  const current = user.photo_original || user.photo;
  if (source && source !== current) return 'Das Foto wurde inzwischen geändert. Bitte wähle den Ausschnitt nochmals.';
  const clean = files.slice(0, source ? 1 : 2).map((f) => (f.size <= MAX_PHOTO_BYTES ? stripJpeg(fs.readFileSync(f.path)) : null));
  if (!clean.length || clean.includes(null)) return 'Das Foto konnte nicht übernommen werden. Bitte lade ein normales Foto (JPG) hoch.';
  const photo = savePortraitFile(user.id, clean[0]);
  const original = source || (clean[1] ? savePortraitFile(user.id, clean[1]) : null);
  db.prepare('UPDATE users SET photo = ?, photo_original = ?, photo_crop = ? WHERE id = ?').run(photo, original, original && parseCrop(crop), user.id);
  removePortraitFiles(user, original);
  return null;
}

function removePortraitFiles(user, keep = null) {
  [user.photo, user.photo_original].forEach((name) => { if (name && name !== keep) removeFile(path.join(PHOTO_DIR, name)); });
}

function deletePortrait(user) {
  db.prepare('UPDATE users SET photo = NULL, photo_original = NULL, photo_crop = NULL WHERE id = ?').run(user.id);
  removePortraitFiles(user);
}

/** Porträts sind nur öffentlich, solange die Person in der Vorstandsliste auf der Website steht. */
function portraitIsPublic(filename) {
  return siteContent().show_board && !!db.prepare(
    "SELECT 1 FROM users WHERE photo = ? AND active = 1 AND account_type = 'vorstand' AND position IS NOT NULL"
  ).get(filename);
}

/** Dateien eines Events löschen (die Einträge verschwinden mit dem Event). */
const removeEventPhotoFiles = (photos) => photos.forEach((p) => removeFile(path.join(PHOTO_DIR, p.filename)));

/**
 * Liefert nur Bilder aus, die auf der Website sind. Fotos zu einem noch nicht veröffentlichten
 * Rückblick (oder das Titelbild eines internen Events) und nicht zugeschnittene Porträts sieht nur der Vorstand.
 */
function sendPhoto(req, res) {
  const p = db.prepare(
    `SELECT p.filename, p.event_id, p.is_teaser, e.is_public, e.recap_published, e.date FROM site_photos p
     LEFT JOIN events e ON e.id = p.event_id WHERE p.filename = ?`
  ).get(String(req.params.name));
  const isPortrait = !p && !!db.prepare('SELECT 1 FROM users WHERE ? IN (photo, photo_original)').get(String(req.params.name));
  const isPublic = isPortrait ? portraitIsPublic(req.params.name) : p && (p.event_id === null || (p.is_teaser ? p.is_public : p.recap_published && p.date <= today()));
  const isBoard = req.user && req.user.account_type === 'vorstand';
  if (!(p || isPortrait) || !(isPublic || isBoard)) return res.status(404).end();
  if (!isPublic) res.set('Cache-Control', 'private, no-store');
  return res.sendFile(p ? p.filename : req.params.name, { root: PHOTO_DIR, ...(isPublic ? { maxAge: '1h' } : { cacheControl: false }) }, (err) => {
    if (err && !res.headersSent) res.status(404).end();
  });
}

module.exports = {
  PHOTO_DIR, MAX_EVENT_PHOTOS, allPhotos, heroPhoto, galleryPhotos, setHero, deletePhoto,
  eventPhotos, allEventPhotos, teaserPhoto, setTeaser, setPortrait, deletePortrait, addEventPhotos, setCover, removeEventPhotoFiles, stripJpeg, sendPhoto,
};
