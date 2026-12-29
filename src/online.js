'use strict';
/*
 * Betrieb im Internet. Ein einziger Schalter: PUBLIC_URL=https://… (die Adresse, unter der Besucher die Website öffnen).
 * Damit gelten alle Einstellungen, die zusammengehören: Cookies nur über HTTPS, echte Besucheradresse vom
 * vorgeschalteten Server, schnelle Seiten ohne technische Fehlermeldungen. Ohne PUBLIC_URL läuft die Website wie bisher lokal.
 * Muss vor express geladen werden, weil express NODE_ENV beim Start liest.
 */
function readPublicUrl(value) {
  if (!value) return '';
  let url = null;
  try { url = new URL(value); } catch { /* unten gemeldet */ }
  if (!url || url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash || url.username) {
    throw new Error('PUBLIC_URL muss eine ganze Adresse ohne Unterseite sein, z.B. https://www.beispiel.ch');
  }
  return url.origin;
}

const PUBLIC_URL = readPublicUrl(process.env.PUBLIC_URL);
const ONLINE = !!PUBLIC_URL;
if (ONLINE) process.env.NODE_ENV ||= 'production';

/** Wie viele Server vor der Website stehen. Nur deren Angaben zu HTTPS und Besucheradresse werden geglaubt. */
function readTrustProxy(value) {
  if (/^(0|false|nein)$/i.test(value || '')) return 'loopback';
  if (!value) return ONLINE ? 1 : 'loopback';
  return Number.isInteger(Number(value)) ? Number(value) : 1;
}
const TRUST_PROXY = readTrustProxy(process.env.TRUST_PROXY);
const COOKIE_SECURE = ONLINE || process.env.COOKIE_SECURE === 'true' ? true : 'auto';

let warned = false;
/** Im Internet nur verschlüsselt. Ohne Angabe des vorgeschalteten Servers gibt es eine klare Meldung statt eines Logins, das nie klappt. */
function requireHttps(req, res, next) {
  if (!ONLINE) return next();
  if (req.secure) {
    res.set('Strict-Transport-Security', 'max-age=15552000');
    return next();
  }
  if (req.get('X-Forwarded-Proto') && ['GET', 'HEAD'].includes(req.method)) return res.redirect(301, PUBLIC_URL + req.originalUrl);
  if (!warned && !req.get('X-Forwarded-Proto')) {
    warned = true;
    console.error('[Online] Eine Anfrage kam ohne die Angabe «X-Forwarded-Proto». Der vorgeschaltete Server muss sie mitschicken (siehe docs/ONLINE.md).');
  }
  return res.status(403).type('text').send(`Diese Website ist nur über ${PUBLIC_URL} erreichbar.\n`);
}

module.exports = { PUBLIC_URL, ONLINE, TRUST_PROXY, COOKIE_SECURE, requireHttps, readPublicUrl, readTrustProxy };
