'use strict';
// Kopie auf GitHub Pages: holt die verlinkten Seiten und ihre ersten Bilder im Voraus, damit der Seitenwechsel sofort klappt.
// Nur dort eingebunden (_header.ejs): Auf der laufenden Website würde ein Abruf im Voraus einmalige Meldungen
// verbrauchen, z.B. «Nachricht gesendet» auf der Kontaktseite.
(() => {
  const net = navigator.connection;
  if (net && (net.saveData || /2g/.test(net.effectiveType))) return; // Datensparmodus oder sehr langsames Netz
  const FIRST_PHOTOS = 3; // so viele Bilder pro Seite, die sonst erst beim Scrollen geladen würden

  /** Verlinkte Seiten dieser Website, jede einmal, ohne die aktuelle. */
  function linkedPages() {
    const here = location.href.split('#')[0];
    const urls = [...document.querySelectorAll('a[href]')]
      .filter((a) => a.origin === location.origin && a.pathname.endsWith('.html'))
      .map((a) => a.href.split('#')[0]);
    return [...new Set(urls)].filter((url) => url !== here);
  }

  function loadImage(src) {
    return new Promise((done) => {
      const img = new Image();
      img.onload = img.onerror = done;
      img.fetchPriority = 'low';
      img.src = src;
    });
  }

  async function warm(url) {
    const res = await fetch(url, { priority: 'low' });
    if (!res.ok) return;
    const page = new DOMParser().parseFromString(await res.text(), 'text/html');
    const images = [...page.querySelectorAll('img[src]')];
    const lazy = images.filter((img) => img.loading === 'lazy').slice(0, FIRST_PHOTOS);
    const wanted = images.filter((img) => img.loading !== 'lazy' || lazy.includes(img));
    await Promise.all(wanted.map((img) => loadImage(new URL(img.getAttribute('src'), url).href)));
  }

  /** Chrome und Edge bauen die Seite zusätzlich schon fertig auf, sobald die Maus auf dem Link steht. */
  function prerenderOnHover() {
    if (!HTMLScriptElement.supports?.('speculationrules')) return;
    const rules = document.createElement('script');
    rules.type = 'speculationrules';
    rules.textContent = JSON.stringify({ prerender: [{ where: { selector_matches: 'a[href*=".html"]:not([target])' }, eagerness: 'moderate' }] });
    document.head.append(rules);
  }

  async function start() {
    prerenderOnHover();
    // Eine Seite nach der anderen, damit die aktuelle Seite nicht gebremst wird
    for (const url of linkedPages()) await warm(url).catch(() => {});
  }

  const whenLoaded = () => {
    if (document.readyState === 'complete') setTimeout(start, 300);
    else window.addEventListener('load', () => setTimeout(start, 300), { once: true });
  };
  // Eine erst im Voraus aufgebaute Seite wartet, bis sie wirklich angezeigt wird
  if (document.prerendering) document.addEventListener('prerenderingchange', whenLoaded, { once: true });
  else whenLoaded();
})();
