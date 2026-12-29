'use strict';
// Menüleiste: merkt sich, ob hinuntergescrollt wurde. Leiste und Logo werden dann kleiner (style.css),
// am Handy wird die Leiste zu einem runden Menüknopf.
// Dazu die Auswahl der Punkte auf der Startseite am Handy.
// Eigene kleine Datei, weil die Kopie auf GitHub Pages app.js nicht lädt.
(() => {
  const root = document.documentElement;
  const button = document.querySelector('.pub-menu-btn');
  const nav = document.querySelector('.pub-nav');
  const actions = document.querySelector('.pub-actions');
  // Im Mitgliederbereich hat das Menü je nach Konto verschieden viele Punkte (members.css).
  // Zuerst die Knöpfe, denn davon hängt ab, wie viel Platz die Punkte haben.
  const measure = () => {
    root.style.setProperty('--actions-height', `${actions.offsetHeight}px`);
    root.style.setProperty('--nav-height', `${nav.offsetHeight}px`);
  };
  const setMenu = (isOpen) => {
    if (isOpen) measure();
    root.classList.toggle('menu-open', isOpen);
    button.setAttribute('aria-expanded', String(isOpen));
  };
  button.addEventListener('click', () => setMenu(!root.classList.contains('menu-open')));
  // Handy gedreht oder Leiste des Browsers ein- und ausgeblendet
  window.addEventListener('resize', () => { if (root.classList.contains('menu-open')) measure(); });
  // Tippen oder Wischen neben dem Menü und die Escape-Taste schliessen es.
  // Das Tippen schliesst nur: Ein Link oder Feld darunter reagiert erst beim nächsten Mal.
  let closedByTap = false;
  document.addEventListener('pointerdown', (e) => {
    closedByTap = root.classList.contains('menu-open') && !e.target.closest('.pub-topbar .topbar-inner');
    if (closedByTap) setMenu(false);
  });
  ['mousedown', 'click'].forEach((type) => document.addEventListener(type, (e) => {
    // Ein Klick mit der Tastatur (detail 0) zählt nicht zum Tippen
    if (!closedByTap || !e.detail) return;
    e.preventDefault();
    e.stopPropagation();
    if (type === 'click') closedByTap = false;
  }, true));
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !root.classList.contains('menu-open')) return;
    setMenu(false);
    button.focus({ preventScroll: true });
  });
  // Mit «Zurück» zeigt der Browser die Seite so, wie sie verlassen wurde
  window.addEventListener('pageshow', (e) => { if (e.persisted) setMenu(false); });

  // Mitgliederbereich am Handy: Das Menü lässt sich seitlich schieben, die aktuelle Seite soll sichtbar sein
  const active = nav.querySelector('.active');
  if (active) nav.scrollLeft += active.getBoundingClientRect().left - nav.getBoundingClientRect().left - (nav.clientWidth - active.offsetWidth) / 2;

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

  // Startseite am Handy: Antippen zeigt den Zusatztext eines Punkts darunter, nochmals antippen schliesst ihn wieder
  const list = document.querySelector('.pub-pillars.is-row');
  if (!list) return;
  const items = [...list.children].filter((li) => li.querySelector('.pub-pillar-detail'));
  const choose = (item) => {
    for (const li of items) {
      const isOpen = li === item && !li.classList.contains('is-open');
      li.classList.toggle('is-open', isOpen);
      li.querySelector('.pub-pillar-head').setAttribute('aria-expanded', String(isOpen));
    }
  };
  for (const li of items) {
    const head = li.querySelector('.pub-pillar-head');
    head.setAttribute('role', 'button');
    head.setAttribute('aria-expanded', 'false');
    head.addEventListener('click', () => choose(li));
    head.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      choose(li);
    });
  }
})();
