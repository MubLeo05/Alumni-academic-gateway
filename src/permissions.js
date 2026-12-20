'use strict';
// Vorstandsämter und was sie dürfen. Admin ist unabhängig vom Amt und darf immer alles.

const POSITIONS = {
  praesidentin: 'Präsidentin',
  vizepraesident: 'Vize-Präsident',
  event: 'Eventverantwortlicher',
  quaestor: 'Quästor',
  mitglieder: 'Mitgliederverantwortlicher',
};

const isAdmin = (u) => !!u && u.role === 'admin';

/** Quästor: Quittungen prüfen, Buchungen erfassen, Rückerstattungen markieren */
const canFinance = (u) => isAdmin(u) || (!!u && u.position === 'quaestor');

/** Eventverantwortlicher: alle Events bearbeiten und löschen */
const canManageAllEvents = (u) => isAdmin(u) || (!!u && u.position === 'event');

/** Präsidium: alle Abstimmungen schliessen und wieder öffnen */
const canManageAllPolls = (u) => isAdmin(u) || (!!u && ['praesidentin', 'vizepraesident'].includes(u.position));

module.exports = { POSITIONS, isAdmin, canFinance, canManageAllEvents, canManageAllPolls };
