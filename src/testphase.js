'use strict';
/*
 * Testphase: Solange sie läuft, sehen alle oben den Knopf «Testphase», und der Admin hat drei Werkzeuge mehr:
 *  - in der «Ansicht als …» auch bearbeiten (auch kandidieren, aber nie abstimmen)
 *  - Wahlen und Abstimmungen in jedem Stand löschen
 * Das Ende ist endgültig: Danach gibt es diese Werkzeuge nicht mehr, und die «Ansicht als …» ist nur zum Anschauen.
 */
const { getSetting, setSetting } = require('./db');

const isTestPhase = () => getSetting('test_phase', '0') === '1' && getSetting('test_phase_ended', '0') !== '1';

function endTestPhase() {
  setSetting('test_phase_ended', '1');
  setSetting('test_phase', '0');
}

module.exports = { isTestPhase, endTestPhase };
