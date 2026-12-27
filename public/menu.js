'use strict';
// Öffentliche Seiten: merkt sich, ob hinuntergescrollt wurde. Leiste und Logo werden dann kleiner (style.css).
// Dazu die Auswahl der Punkte auf der Startseite am Handy.
// Eigene kleine Datei, weil die Kopie auf GitHub Pages app.js nicht lädt.
(() => {
  const root = document.documentElement;
  const update = () => {
    // Zwei Schwellen, damit die Leiste an der Grenze nicht hin und her springt
    if (window.scrollY > 60) root.classList.add('is-scrolled');
    else if (window.scrollY < 20) root.classList.remove('is-scrolled');
  };
  window.addEventListener('scroll', update, { passive: true });
  update();

  // Startseite am Handy: Antippen wählt einen der drei Punkte, sein Zusatztext steht dann darunter
  const list = document.querySelector('.pub-pillars.is-row');
  if (!list) return;
  const open = (e) => {
    const item = e.target.closest('li');
    if (!item || !item.querySelector('.pub-pillar-detail')) return;
    for (const li of list.children) li.classList.toggle('is-open', li === item);
  };
  list.addEventListener('click', open);
  list.addEventListener('focusin', open);
})();
