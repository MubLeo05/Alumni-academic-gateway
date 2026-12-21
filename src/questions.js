'use strict';
// Zusatzfragen bei der Event-Anmeldung (z.B. «Was isst du?»: alles / vegetarisch / vegan).
// Mit Antworten zur Auswahl (options, eine pro Zeile) oder ohne = freier Text.
const { db } = require('./db');
const { str } = require('./helpers');

const MAX_QUESTIONS = 15;
const MAX_OPTIONS = 20;

function questionsFor(eventId) {
  return db.prepare('SELECT * FROM event_questions WHERE event_id = ? ORDER BY id').all(eventId)
    .map((q) => ({ ...q, options: q.options ? q.options.split('\n') : [] }));
}

/** Frage aus dem Formular des Vorstands lesen. */
function readQuestion(body) {
  const label = str(body.label, 200);
  const options = [...new Set(str(body.options, 3000).split(/\r?\n/).map((o) => o.trim().slice(0, 100)).filter(Boolean))];
  const required = body.required === '1' ? 1 : 0;
  const error = !label ? 'Bitte gib die Frage ein.'
    : options.length === 1 ? 'Bitte gib mindestens zwei Antworten an – oder keine, dann ist es ein freies Textfeld.'
      : options.length > MAX_OPTIONS ? `Es sind höchstens ${MAX_OPTIONS} Antworten möglich.` : null;
  return { label, options: options.join('\n') || null, required, error };
}

/** Antworten eines Besuchers lesen und prüfen. Liefert { answers: { frageId: text }, error }. */
function readAnswers(questions, body) {
  const answers = {};
  let error = null;
  for (const q of questions) {
    const a = str(body[`q_${q.id}`], 500);
    if (a && q.options.length && !q.options.includes(a)) {
      error ||= `Bitte wähle bei «${q.label}» eine der Antworten aus.`;
      continue;
    }
    answers[q.id] = a;
    if (!a && q.required) error ||= `Bitte beantworte die Frage «${q.label}».`;
  }
  return { answers, error };
}

function saveAnswers(guestId, answers) {
  const insert = db.prepare('INSERT INTO guest_answers (guest_id, question_id, answer) VALUES (?, ?, ?)');
  for (const [qid, answer] of Object.entries(answers)) if (answer) insert.run(guestId, Number(qid), answer);
}

/** Alle Antworten eines Events: Map gastId -> { frageId: antwort } */
function answersFor(eventId) {
  const map = new Map();
  for (const r of db.prepare(
    'SELECT a.* FROM guest_answers a JOIN event_questions q ON q.id = a.question_id WHERE q.event_id = ?'
  ).all(eventId)) {
    if (!map.has(r.guest_id)) map.set(r.guest_id, {});
    map.get(r.guest_id)[r.question_id] = r.answer;
  }
  return map;
}

/** Fragen mit Auszählung für die Event-Seite (bei Auswahlfragen: wie oft jede Antwort). */
function questionStats(eventId, answers = answersFor(eventId)) {
  const all = [...answers.values()];
  return questionsFor(eventId).map((q) => {
    const given = all.map((a) => a[q.id]).filter(Boolean);
    // Auch Antworten zählen, die inzwischen nicht mehr zur Auswahl stehen
    const labels = q.options.length ? [...new Set([...q.options, ...given])] : [];
    return { ...q, answered: given.length, counts: labels.map((l) => ({ label: l, n: given.filter((g) => g === l).length })) };
  });
}

module.exports = { MAX_QUESTIONS, questionsFor, readQuestion, readAnswers, saveAnswers, answersFor, questionStats };
