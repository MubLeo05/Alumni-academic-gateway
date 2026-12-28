'use strict';
// Vorstandsämter und was sie dürfen. Admin ist unabhängig vom Amt und darf immer alles.
// Ein Konto kann mehrere Ämter haben; sie stehen kommagetrennt in users.position (z.B. "vizepraesident,event").

const POSITIONS = {
  praesidentin: 'Präsidentin',
  vizepraesident: 'Vize-Präsident',
  event: 'Eventverantwortlicher',
  quaestor: 'Quästor',
  mitglieder: 'Mitgliederverantwortlicher',
};

// Kontotypen (users.account_type), in der Reihenfolge der Benutzerliste
const ACCOUNT_TYPES = { vorstand: 'Vorstand', mitglied: 'Vereinsmitglied', schule: 'Schule' };

/** Ämter eines Kontos als Liste von Schlüsseln, in der festen Reihenfolge von POSITIONS. */
function positionsOf(u) {
  const keys = String((u && u.position) || '').split(',');
  return Object.keys(POSITIONS).filter((k) => keys.includes(k));
}

/** Liste von Schlüsseln -> Wert für die Datenbank (oder null) */
function positionsValue(keys) {
  const valid = Object.keys(POSITIONS).filter((k) => keys.includes(k));
  return valid.length ? valid.join(',') : null;
}

const hasPosition = (u, ...keys) => positionsOf(u).some((k) => keys.includes(k));
const isAdmin = (u) => !!u && u.role === 'admin';

/** Quästor: Quittungen prüfen, Buchungen und Budgets erfassen, Rückerstattungen markieren */
const canFinance = (u) => isAdmin(u) || hasPosition(u, 'quaestor');

/** Eventverantwortlicher: alle Events bearbeiten und löschen */
const canManageAllEvents = (u) => isAdmin(u) || hasPosition(u, 'event');

/** Präsidium: alle Abstimmungen schliessen und wieder öffnen */
const canManageAllPolls = (u) => isAdmin(u) || hasPosition(u, 'praesidentin', 'vizepraesident');

/** Mitgliederverantwortlicher (und Quästor): Mitgliederliste und Mitgliederbeiträge führen */
const canManageMembers = (u) => isAdmin(u) || hasPosition(u, 'mitglieder', 'quaestor');

/** Darf jemand überhaupt Quittungen prüfen? Quästor, Präsidentin, Vize-Präsident (und Admin). */
const canReviewReceipts = (u) => isAdmin(u) || hasPosition(u, 'quaestor', 'praesidentin', 'vizepraesident');

/**
 * Darf u diese Quittung (Ausgabe) genehmigen oder ablehnen?
 * Es braucht immer eine zweite Person: Weder wer das Geld ausgelegt hat (submitted_by), noch wer die Quittung erfasst
 * (created_by) oder zuletzt Betrag, Beleg, Person oder Zahlungsart geändert hat (edited_by), darf sie prüfen.
 * Das gilt für alle, auch für den Admin (Ausstand nach Art. 21 Abs. 5 der Statuten).
 * Einnahmen sind keine Quittungen; die verbucht der Quästor selbst.
 */
function canApproveReceipt(u, t) {
  if (t.kind === 'einnahme') return canFinance(u);
  return canReviewReceipts(u) && ![t.submitted_by, t.created_by, t.edited_by].includes(u.id);
}

/** Teilnahmebeiträge eines Events gutschreiben: Präsidentin oder Vize-Präsident (und Admin). */
const canApproveEventFees = (u) => isAdmin(u) || hasPosition(u, 'praesidentin', 'vizepraesident');

module.exports = {
  POSITIONS, ACCOUNT_TYPES, positionsOf, positionsValue, hasPosition,
  isAdmin, canFinance, canManageAllEvents, canManageAllPolls, canManageMembers,
  canReviewReceipts, canApproveReceipt, canApproveEventFees,
};
