'use strict';
// Bewegung auf allen Seiten (Aussehen in motion.css), auch auf der Kopie bei GitHub Pages:
// 1. leuchtender Rand, solange die Website lädt  2. Knöpfe geben beim Drücken nach und federn zurück
// 3. Beschriftungen wechseln Buchstabe für Buchstabe  4. Symbole wechseln weich
// Steht ohne «defer» im Kopf der Seite, damit der Rand schon beim Laden leuchtet. app.js benutzt window.aagMotion.
window.aagMotion = (() => {
  const root = document.documentElement;
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  const SPRING = 'cubic-bezier(.34, 1.56, .64, 1)';

  // ---------- 1. Leuchtender Rand ----------
  const MIN_GLOW = 500; // so lange mindestens, sonst wäre es bei schnellen Seiten nur ein Flackern
  const MAX_GLOW = 25000; // falls nie eine neue Seite kommt, z.B. bei einem Download oder ohne Internet
  let glowTimer = 0;
  let turnTimer = 0;
  const glow = (on) => {
    clearTimeout(glowTimer);
    clearTimeout(turnTimer);
    root.classList.toggle('is-loading', on);
    // Das Licht dreht weiter, bis der Rand ganz ausgeblendet ist. Danach steht es still und braucht keine Rechenleistung.
    if (on) root.classList.add('is-glowing');
    else turnTimer = setTimeout(() => root.classList.remove('is-glowing'), 750);
    if (on) glowTimer = setTimeout(glow, MAX_GLOW, false);
  };
  glow(true);
  const started = performance.now();
  window.addEventListener('load', () => {
    clearTimeout(glowTimer);
    glowTimer = setTimeout(glow, Math.max(0, MIN_GLOW - (performance.now() - started)), false);
  });
  // Mit «Zurück» kommt die Seite so aus dem Speicher, wie sie verlassen wurde
  window.addEventListener('pageshow', (ev) => { if (ev.persisted) glow(false); });
  window.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') glow(false); }); // Laden abgebrochen
  // Am Fenster hören: Dann ist schon klar, ob ein anderes Skript den Klick oder das Absenden abgebrochen hat
  window.addEventListener('click', (ev) => {
    const a = ev.target.closest?.('a[href]');
    if (!a || ev.defaultPrevented || ev.button || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
    if (a.origin !== window.location.origin || (a.target && a.target !== '_self') || a.hasAttribute('download') || a.pathname.endsWith('.csv')) return;
    if (a.hash && a.pathname + a.search === window.location.pathname + window.location.search) return; // Sprung auf derselben Seite
    glow(true);
  });
  window.addEventListener('submit', (ev) => { if (!ev.defaultPrevented && ev.target.target !== '_blank') glow(true); });

  /** Rand für einen Abruf im Hintergrund, aber nur, wenn er spürbar dauert. */
  const glowWhile = async (promise) => {
    const wait = setTimeout(glow, 250, true);
    try { return await promise; } finally { clearTimeout(wait); glow(false); }
  };

  // ---------- 2. Knöpfe: drücken macht sie breit und flach, beim Loslassen strecken sie sich und federn aus ----------
  const BUTTONS = '.btn, .pay-btn, .btn-icon, .tab, .pub-menu-btn';
  let pressed = null;
  const press = (el) => {
    // Grosse Knöpfe verformen sich anteilig weniger, sonst wirkt es übertrieben
    const x = Math.min(0.08, 10 / el.offsetWidth);
    const y = Math.min(0.17, 7 / el.offsetHeight);
    const down = el.animate({ scale: ['1 1', `${1 + x} ${1 - y}`] }, { duration: 130, easing: 'ease-out', fill: 'forwards' });
    el.classList.add('is-pressed'); // Tippfläche bleibt gross, sonst ginge ein Klick am Rand verloren (motion.css)
    pressed = { el, x, y, down };
  };
  const release = () => {
    if (!pressed) return;
    const { el, x, y, down } = pressed;
    pressed = null;
    // Auch bei kurzem Tippen zuerst ganz hinunter
    down.finished.then(() => {
      el.animate({
        scale: [`${1 + x} ${1 - y}`, `${1 - x * 0.7} ${1 + y * 0.75}`, `${1 + x * 0.35} ${1 - y * 0.35}`, `${1 - x * 0.12} ${1 + y * 0.12}`, '1 1'],
        offset: [0, 0.3, 0.58, 0.8, 1],
      }, { duration: 650, easing: 'ease-in-out' });
      down.cancel();
      if (pressed?.el !== el) el.classList.remove('is-pressed');
    }, () => {});
  };
  const buttonOf = (ev) => {
    const el = calm.matches ? null : ev.target.closest?.(BUTTONS);
    return el && !el.disabled ? el : null;
  };
  document.addEventListener('pointerdown', (ev) => {
    const el = ev.button ? null : buttonOf(ev);
    if (!el) return;
    release();
    press(el);
  });
  ['pointerup', 'pointercancel', 'blur'].forEach((type) => window.addEventListener(type, release));
  // Mit der Tastatur gibt es kein Drücken und Loslassen
  document.addEventListener('click', (ev) => {
    const el = ev.detail ? null : buttonOf(ev);
    if (el && ev.isTrusted) { release(); press(el); release(); }
  });

  // ---------- 4. Symbole ----------
  const ICONS = {
    copy: 'M9 9h11v11H9zM15 9V4H4v11h5',
    check: 'M4.5 12.5l5 5L19.5 7',
    cross: 'M6 6l12 12M18 6L6 18',
    eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
    'eye-off': 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM4 20L20 4',
    mail: 'M3 6h18v12.5H3zM3.5 6.5L12 13.5l8.5-7',
    'mail-open': 'M3 9.5l9-6.5 9 6.5V20H3zM3.5 10l8.5 6 8.5-6',
    busy: 'M12 3.5a8.5 8.5 0 1 1-8.5 8.5',
  };
  const drawIcon = (name) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add(`icon-${name}`);
    svg.append(document.createElementNS(svg.namespaceURI, 'path'));
    svg.firstChild.setAttribute('d', ICONS[name]);
    return svg;
  };
  /** Symbol in <span class="icon"> auswechseln: Das alte dreht sich weg, das neue springt hervor. */
  const swapIcon = (holder, name) => {
    if (holder.dataset.icon === name && holder.firstElementChild) return;
    const old = [...holder.children];
    const next = drawIcon(name);
    holder.dataset.icon = name;
    holder.append(next);
    if (calm.matches || !holder.offsetWidth) { old.forEach((o) => o.remove()); return; }
    next.animate({ scale: [0.2, 1], rotate: ['-70deg', '0deg'] }, { duration: 500, easing: SPRING });
    next.animate({ opacity: [0, 1] }, { duration: 220 });
    old.forEach((o) => {
      o.animate({ scale: [1, 0.2], rotate: ['0deg', '70deg'], opacity: [1, 0] }, { duration: 260, easing: 'ease-in', fill: 'forwards' })
        .finished.then(() => o.remove(), () => o.remove());
    });
  };
  const pop = (el) => { if (!calm.matches) el.animate({ scale: [0.4, 1.25, 0.94, 1] }, { duration: 520, easing: 'ease-out' }); };

  // ---------- 3. Beschriftungen ----------
  const running = new WeakMap(); // Beschriftung -> laufenden Wechsel beenden
  /** Die Beschriftung als eigenes Element, damit Symbole und Zusätze daneben stehen bleiben. */
  const labelOf = (el) => {
    const found = el.querySelector(':scope > .morph-text');
    if (found) return found;
    const label = document.createElement('span');
    label.className = 'morph-text';
    const text = [...el.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
    if (text) { text.replaceWith(label); label.textContent = text.textContent.trim(); } else el.append(label);
    return label;
  };
  /** Mitte jedes Buchstabens, bei Knöpfen von deren Mitte aus gemessen, sonst vom linken Rand. */
  const measure = (label, frame, centered) => {
    const box = frame.getBoundingClientRect();
    const zoom = frame.offsetWidth / box.width || 1; // ein gedrückter Knopf ist gerade verformt
    const range = document.createRange();
    const node = label.firstChild;
    const letters = [];
    let at = 0;
    for (const char of node ? node.data : '') {
      range.setStart(node, at);
      range.setEnd(node, at += char.length);
      const r = range.getBoundingClientRect();
      if (char.trim() && r.width) letters.push({ char, x: (r.left + r.width / 2 - box.left - (centered ? box.width / 2 : 0)) * zoom, y: r.top + r.height / 2 - box.top - box.height / 2 });
    }
    return { letters, width: parseFloat(getComputedStyle(frame).width) };
  };
  /** Buchstaben, die in beiden Wörtern in gleicher Reihenfolge vorkommen: Paare [alt, neu]. */
  const shared = (a, b) => {
    const len = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
    const same = (i, j) => a[i].char.toLowerCase() === b[j].char.toLowerCase();
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) len[i][j] = same(i, j) ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
    const pairs = new Map();
    for (let i = 0, j = 0; i < a.length && j < b.length;) {
      if (same(i, j)) pairs.set(b[j++], a[i++]);
      else if (len[i + 1][j] >= len[i][j + 1]) i++;
      else j++;
    }
    return pairs;
  };
  const TIME = 600;
  /** Text wechseln: Gemeinsame Buchstaben gleiten an ihren neuen Platz, die übrigen blenden aus und ein. icon wechselt das Symbol davor, also ändert, was sonst noch im Knopf steht. */
  const morph = (el, text, icon, also = () => {}) => {
    const label = labelOf(el);
    running.get(label)?.();
    const iconNow = el.querySelector(':scope > .icon');
    const setIcon = () => {
      if (icon === undefined) return;
      if (!icon) { iconNow?.remove(); return; }
      const holder = iconNow || document.createElement('span');
      if (!iconNow) { holder.className = 'icon'; el.prepend(holder); }
      swapIcon(holder, icon);
    };
    const changed = label.textContent !== text;
    if (!changed && icon === undefined) { also(); return; }
    if (calm.matches || !el.offsetWidth || text.length > 80) { setIcon(); also(); label.textContent = text; return; }
    const centered = el.matches('.btn');
    const before = measure(label, el, centered);
    setIcon();
    also();
    if (changed) label.textContent = text;
    const after = measure(label, el, centered);
    const timing = { duration: TIME, easing: 'cubic-bezier(.3, .8, .3, 1)', fill: 'both' };
    const moves = [];
    if (centered && Math.abs(before.width - after.width) > 0.5) moves.push(el.animate({ width: [`${before.width}px`, `${after.width}px`] }, timing));
    // Die Buchstaben stehen in data-char statt im Text: Vorgelesen und ausgelesen wird immer nur die richtige Beschriftung
    const layer = document.createElement('span');
    layer.className = `morph-layer${centered ? ' is-centered' : ''}`;
    layer.setAttribute('aria-hidden', 'true');
    const put = (l, frames, options) => {
      const s = document.createElement('span');
      s.dataset.char = l.char;
      s.style.left = `${l.x}px`;
      s.style.top = `${l.y}px`;
      layer.append(s);
      moves.push(s.animate(frames, { ...timing, ...options }));
    };
    const pairs = shared(before.letters, after.letters);
    const kept = new Set(pairs.values());
    before.letters.filter((l) => !kept.has(l)).forEach((l) => put(l, { opacity: [1, 0], filter: ['blur(0)', 'blur(4px)'], scale: [1, 0.6] }, { duration: TIME * 0.45 }));
    after.letters.forEach((l) => {
      const from = pairs.get(l);
      if (from) put(l, { translate: [`${from.x - l.x}px ${from.y - l.y}px`, '0 0'] });
      else put(l, { opacity: [0, 1], filter: ['blur(4px)', 'blur(0)'], scale: [0.6, 1] }, { duration: TIME * 0.65, delay: TIME * 0.3 });
    });
    el.classList.add('is-morphing');
    el.append(layer);
    const end = () => {
      running.delete(label);
      clearTimeout(timer);
      moves.forEach((m) => m.cancel());
      layer.remove();
      el.classList.remove('is-morphing');
    };
    const timer = setTimeout(end, TIME + 20);
    running.set(label, end);
  };
  /** Knopf arbeitet: Kreis und auf Wunsch neuer Text. Liefert die Funktion, die alles zurückstellt. */
  const busy = (button, text) => {
    const label = labelOf(button).textContent;
    const icon = button.querySelector(':scope > .icon')?.dataset.icon || null;
    button.classList.add('is-busy');
    morph(button, text || label, 'busy');
    return () => { button.classList.remove('is-busy'); morph(button, label, icon); };
  };

  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('.icon[data-icon]').forEach((holder) => { if (!holder.firstElementChild) holder.append(drawIcon(holder.dataset.icon)); });
    // Knöpfe, die das E-Mail-Programm öffnen: Das dauert oft einen Moment, und auf der Seite selbst passiert sonst nichts
    document.querySelectorAll('a.btn[href^="mailto:"]').forEach((a) => {
      const label = labelOf(a).textContent;
      let back = 0;
      a.addEventListener('click', () => {
        clearTimeout(back);
        morph(a, 'E-Mail wird geöffnet', 'mail-open');
        back = setTimeout(morph, 3000, a, label, 'mail');
      });
    });
  });

  return { glow, glowWhile, morph, swapIcon, pop, busy };
})();
