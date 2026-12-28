'use strict';
// Öffentliche Seiten: merkt sich, ob hinuntergescrollt wurde. Leiste und Logo werden dann kleiner (style.css),
// am Handy wird die Leiste zu einem runden Menüknopf.
// Dazu die Auswahl der Punkte auf der Startseite am Handy.
// Eigene kleine Datei, weil die Kopie auf GitHub Pages app.js nicht lädt.
(() => {
  const root = document.documentElement;
  const button = document.querySelector('.pub-menu-btn');
  const setMenu = (isOpen) => {
    root.classList.toggle('menu-open', isOpen);
    button.setAttribute('aria-expanded', String(isOpen));
  };
  button.addEventListener('click', () => setMenu(!root.classList.contains('menu-open')));
  // Tippen oder Wischen neben dem Menü und die Escape-Taste schliessen es
  document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.pub-topbar .topbar-inner')) setMenu(false); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !root.classList.contains('menu-open')) return;
    setMenu(false);
    button.focus({ preventScroll: true });
  });
  // Mit «Zurück» zeigt der Browser die Seite so, wie sie verlassen wurde
  window.addEventListener('pageshow', (e) => { if (e.persisted) setMenu(false); });

  const narrow = window.matchMedia('(max-width: 860px)');
  let shrinking = 0;
  const shrink = () => {
    root.classList.remove('is-shrinking');
    root.classList.add('is-scrolled');
    shrinking = 0;
  };
  const update = () => {
    // Zwei Schwellen, damit die Leiste an der Grenze nicht hin und her springt
    if (window.scrollY > 60) {
      if (shrinking || root.classList.contains('is-scrolled')) return;
      if (!narrow.matches) { shrink(); return; }
      // Am Handy blendet zuerst der Inhalt der Leiste aus (style.css), dann wird sie zum Menüknopf
      root.classList.add('is-shrinking');
      shrinking = setTimeout(shrink, 200);
    } else if (window.scrollY < 20 && (shrinking || root.classList.contains('is-scrolled'))) {
      clearTimeout(shrinking);
      shrinking = 0;
      root.classList.remove('is-shrinking', 'is-scrolled');
      setMenu(false);
    }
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
