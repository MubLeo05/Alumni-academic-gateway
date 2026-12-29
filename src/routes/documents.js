'use strict';
// Vereinsdokumente: Statuten und Protokolle der Vereinsversammlung. Lesen: alle mit Login. Hochladen/Löschen: Präsidium und Admin.
const express = require('express');
const path = require('node:path');
const { db, UPLOAD_DIR } = require('../db');
const { forbidden, withUpload } = require('../middleware');
const { canManageAllPolls: canManage } = require('../permissions');
const { flash, str, isIsoDate, removeFile } = require('../helpers');

const router = express.Router();
const CATEGORIES = { statuten: 'Statuten', protokoll: 'Protokoll der Vereinsversammlung' };

const listOf = (category) => db.prepare(
  `SELECT d.*, u.display_name AS uploader FROM documents d LEFT JOIN users u ON u.id = d.uploaded_by
   WHERE d.category = ? ORDER BY COALESCE(d.doc_date, substr(d.created_at, 1, 10)) DESC, d.id DESC`
).all(category);

router.get('/', (req, res) => {
  res.render('documents/index', {
    title: 'Dokumente', statuten: listOf('statuten'), protokolle: listOf('protokoll'),
    canManage: canManage(req.user), CATEGORIES,
  });
});

router.post('/', withUpload('file'), (req, res) => {
  const drop = () => { if (req.file) removeFile(req.file.path); };
  if (!canManage(req.user)) { drop(); return forbidden(res); }
  const category = Object.hasOwn(CATEGORIES, String(req.body.category)) ? String(req.body.category) : null;
  const docDate = str(req.body.doc_date, 10);
  let error = req.uploadError || (!req.file ? 'Bitte wähle eine Datei aus.' : null);
  if (!error && !category) error = 'Bitte wähle aus, ob es Statuten oder ein Protokoll sind.';
  if (!error && category === 'protokoll' && !isIsoDate(docDate)) error = 'Bitte gib das Datum der Vereinsversammlung an.';
  if (!error && docDate && !isIsoDate(docDate)) error = 'Das Datum ist ungültig.';
  if (error) { drop(); flash(req, 'error', error); return res.redirect('/mitgliederbereich/dokumente'); }
  const title = str(req.body.title, 200) || req.file.originalname.replace(/\.[^.]+$/, '').slice(0, 200);
  db.prepare('INSERT INTO documents (category, title, doc_date, filename, original_name, size_bytes, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(category, title, docDate || null, req.file.filename, req.file.originalname.slice(0, 200), req.file.size, req.user.id);
  flash(req, 'success', `«${title}» hochgeladen. Alle Mitglieder können es jetzt unter «Dokumente» öffnen.`);
  res.redirect('/mitgliederbereich/dokumente');
});

// Öffnen: PDFs und Bilder direkt im Browser, unter dem ursprünglichen Dateinamen
router.get('/:id', (req, res) => {
  const d = db.prepare('SELECT * FROM documents WHERE id = ?').get(Number(req.params.id));
  if (!d) return res.status(404).render('error', { title: 'Nicht gefunden', message: 'Dieses Dokument gibt es nicht.' });
  const file = path.join(UPLOAD_DIR, d.filename);
  const missing = (err) => { if (err && !res.headersSent) res.removeHeader('Content-Disposition'), res.status(404).render('error', { title: 'Nicht gefunden', message: 'Die Datei zu diesem Dokument fehlt.' }); };
  if (/\.(pdf|jpe?g|png|webp|gif)$/i.test(d.filename)) {
    res.set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(d.original_name)}`);
    return res.sendFile(file, missing);
  }
  res.download(file, d.original_name, missing);
});

router.post('/:id/loeschen', (req, res) => {
  if (!canManage(req.user)) return forbidden(res);
  const d = db.prepare('SELECT * FROM documents WHERE id = ?').get(Number(req.params.id));
  if (d) {
    db.prepare('DELETE FROM documents WHERE id = ?').run(d.id);
    removeFile(path.join(UPLOAD_DIR, d.filename));
    flash(req, 'success', `«${d.title}» gelöscht.`);
  }
  res.redirect('/mitgliederbereich/dokumente');
});

module.exports = router;
