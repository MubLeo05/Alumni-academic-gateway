'use strict';
// Öffentliche Seiten: merkt sich, ob hinuntergescrollt wurde. Die Leiste wird dann auf schmalen Bildschirmen kleiner (style.css).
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
})();
