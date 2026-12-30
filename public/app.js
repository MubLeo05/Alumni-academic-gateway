'use strict';
// Kleine Verbesserungen im Browser. Die Seite funktioniert auch ohne JavaScript.

const { morph, swapIcon, pop, busy } = window.aagMotion; // motion.js

// Nach dem Abmelden zeigt «Zurück» manchmal noch die alte Seite aus dem Speicher des Browsers: neu laden, wenn die Anmeldung weg ist
window.addEventListener('pageshow', async (ev) => {
  if (!ev.persisted || !window.location.pathname.startsWith('/mitgliederbereich')) return;
  try {
    const res = await fetch(window.location.href, { method: 'HEAD', redirect: 'manual', credentials: 'same-origin' });
    if (res.type === 'opaqueredirect') window.location.reload();
  } catch { /* ohne Internet bleibt die Seite stehen */ }
});

/*
 * War die Anmeldung beim Speichern abgelaufen, ist der getippte Text sonst verloren. Darum beim Absenden im Fenster
 * (sessionStorage) merken und nach dem Login wieder einsetzen. Nie dabei: Passwörter, Dateien und versteckte Felder.
 */
function keepDrafts() {
  const KEY = 'aag-entwurf';
  const here = window.location.pathname + window.location.search;
  const { user } = document.body.dataset;
  const clear = () => { try { sessionStorage.removeItem(KEY); } catch { /* gesperrt */ } };
  const write = (draft) => { try { sessionStorage.setItem(KEY, JSON.stringify(draft)); } catch { /* gesperrt oder voll */ } };
  let draft = null;
  try { draft = JSON.parse(sessionStorage.getItem(KEY)); } catch { clear(); }

  const fieldsOf = (form) => [...form.elements].filter((el) => el.name && !['hidden', 'password', 'file', 'submit', 'button'].includes(el.type) && !el.closest('.pw-field'));
  const actionOf = (form) => new URL(form.getAttribute('action') || here, window.location.href).pathname;

  if (draft) {
    if (window.location.pathname === '/mitgliederbereich/login' || document.querySelector('[data-form-expired]')) write({ ...draft, failed: true });
    else if (user && (!draft.failed || draft.user !== user)) clear();
    else if (user && draft.path === here) {
      clear();
      const form = [...document.querySelectorAll('form[method="post"]')].find((f) => actionOf(f) === draft.action);
      if (form) {
        fieldsOf(form).forEach((el) => {
          const saved = draft.fields.find((f) => f.name === el.name && (!f.choice || f.value === el.value));
          if (!saved) return;
          if (saved.choice) el.checked = saved.checked;
          else el.value = saved.value;
          el.dispatchEvent(new Event(saved.choice ? 'change' : 'input', { bubbles: true }));
        });
        const note = document.createElement('div');
        note.className = 'flash flash-info';
        note.setAttribute('role', 'status');
        note.textContent = `Deine Eingaben sind wieder da, aber noch nicht gespeichert.${form.querySelector('input[type="file"]') ? ' Dateien musst du nochmals auswählen.' : ''}`;
        form.before(note);
        note.scrollIntoView({ block: 'center' });
      }
    }
  }

  document.addEventListener('submit', (ev) => {
    const form = ev.target;
    if (!user || ev.defaultPrevented || form.method !== 'post') return;
    const action = actionOf(form);
    if (action === '/mitgliederbereich/logout') { clear(); return; }
    if (/^\/mitgliederbereich\/(passwoerter|konto)/.test(action)) return;
    const fields = fieldsOf(form).map((el) => (['checkbox', 'radio'].includes(el.type)
      ? { name: el.name, value: el.value, choice: true, checked: el.checked } : { name: el.name, value: el.value }));
    if (fields.length) write({ path: here, action, user, fields });
  });
}

document.addEventListener('DOMContentLoaded', () => {
  // Sicherheitsabfrage vor Löschen/Schliessen
  document.querySelectorAll('form[data-confirm]').forEach((form) => {
    form.addEventListener('submit', (ev) => {
      if (!window.confirm(form.dataset.confirm)) ev.preventDefault();
    });
  });

  // Was der gedrückte Knopf während des Absendens zeigt. data-once="…" beim Formular geht vor, ohne passendes Wort dreht sich nur der Kreis.
  const BUSY_TEXTS = [
    [/speichern$/i, 'Wird gespeichert …'], [/(senden|schicken)$/i, 'Wird gesendet …'], [/hochladen$/i, 'Wird hochgeladen …'],
    [/einreichen$/i, 'Wird eingereicht …'], [/^(verbindlich )?anmelden/i, 'Wird angemeldet …'], [/^genehmigen/i, 'Wird genehmigt …'],
  ];
  const busyText = (form, button) => form.dataset.once
    || (button.matches('.btn-small') ? null : BUSY_TEXTS.find(([word]) => word.test(button.textContent.trim()))?.[1]);

  // Alle Formulare nur einmal absenden: Knöpfe sperren, der gedrückte zeigt, dass etwas läuft.
  // Der Server erkennt Doppelte zusätzlich selbst (src/once.js).
  const sent = new Map(); // Formular -> freigeben
  document.addEventListener('submit', (ev) => {
    const form = ev.target;
    // Abgebrochen (Sicherheitsabfrage) oder von einem Skript unten übernommen
    if (ev.defaultPrevented || form.method !== 'post') return;
    if (sent.has(form)) { ev.preventDefault(); return; }
    const buttons = [...form.elements].filter((el) => el.type === 'submit' && !el.disabled);
    const clicked = ev.submitter || buttons[0];
    let reset = null;
    let timer = 0;
    sent.set(form, () => {
      clearTimeout(timer);
      sent.delete(form);
      buttons.forEach((b) => { b.disabled = false; });
      if (reset) reset();
    });
    // Erst nach dem Absenden sperren: Ein gesperrter Knopf würde seinen Wert nicht mitschicken
    setTimeout(() => {
      if (!sent.has(form)) return;
      buttons.forEach((b) => { b.disabled = true; });
      if (clicked?.matches('.btn')) reset = busy(clicked, busyText(form, clicked));
    });
    // Falls nie eine Antwort kommt, z.B. ohne Internet
    timer = setTimeout(() => sent.get(form)?.(), 20000);
  });
  // Mit «Zurück» wieder auf der Seite: Knöpfe freigeben
  window.addEventListener('pageshow', () => [...sent.values()].forEach((release) => release()));

  // Gästeliste durchsuchen
  const search = document.getElementById('guest-search');
  const list = document.getElementById('guest-list');
  if (search && list) {
    search.addEventListener('input', () => {
      const q = search.value.trim().toLowerCase();
      list.querySelectorAll('.guest').forEach((li) => {
        li.hidden = q !== '' && !li.dataset.name.includes(q);
      });
    });
  }

  // Umschalter ohne Neuladen der Seite: anwesend, Beitrag bezahlt (wichtig am Eingang mit dem Handy).
  // Antwort des Servers: { on, meta, counters: { elementId: wert } }
  document.querySelectorAll('.toggle-form').forEach((form) => {
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const li = form.closest('.guest');
      const btn = form.querySelector('button');
      const stateInput = form.querySelector('input[name="present"]');
      btn.disabled = true;
      try {
        const res = await fetch(form.action, {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams(new FormData(form)),
          credentials: 'same-origin',
        });
        if (!res.ok || !(res.headers.get('Content-Type') || '').includes('json')) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        li.classList.toggle(form.dataset.onClass, data.on);
        btn.setAttribute('aria-pressed', data.on ? 'true' : 'false');
        const tick = btn.querySelector('.tick');
        if (tick && data.on) pop(tick);
        stateInput.value = data.on ? '0' : '1';
        const meta = li.querySelector(form.dataset.meta);
        if (meta) meta.textContent = data.meta || '';
        Object.entries(data.counters || {}).forEach(([id, value]) => {
          const el = document.getElementById(id);
          if (!el) return;
          if (el.tagName === 'METER') el.value = value;
          else morph(el, String(value));
        });
        if (search && search.value) { search.value = ''; search.dispatchEvent(new Event('input')); if (window.matchMedia('(hover: hover)').matches) search.focus(); else search.blur(); }
      } catch (err) {
        // Fallback: normales Absenden (zeigt auch Fehlermeldungen an)
        form.submit();
      } finally {
        btn.disabled = false;
      }
    });
  });

  // Auge in jedem Passwortfeld: zeigt, was man gerade eintippt. Beim Absenden wieder verdeckt, sonst merkt sich der Browser den Text.
  document.querySelectorAll('input[type="password"]').forEach((input) => {
    const field = document.createElement('span');
    field.className = 'pw-field';
    const eye = document.createElement('button');
    eye.type = 'button';
    eye.className = 'pw-eye';
    const icon = document.createElement('span');
    icon.className = 'icon';
    eye.append(icon);
    // Der Knopf liegt in der Beschriftung des Felds und soll nicht mit vorgelesen werden
    if (input.labels[0]) input.setAttribute('aria-label', input.labels[0].textContent.replace(/\s+/g, ' ').trim());
    const { activeElement } = document;
    input.before(field);
    field.append(input, eye);
    if (activeElement === input) input.focus();
    const show = (on) => {
      input.type = on ? 'text' : 'password';
      eye.title = on ? 'Passwort verbergen' : 'Passwort anzeigen';
      eye.setAttribute('aria-label', eye.title);
      swapIcon(icon, on ? 'eye-off' : 'eye');
    };
    show(false);
    eye.addEventListener('click', () => show(input.type === 'password'));
    if (input.form) input.form.addEventListener('submit', () => show(false));
  });

  // Passwort-Speicher: anzeigen / kopieren (wird serverseitig protokolliert)
  const copyText = async (text) => {
    try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
  };
  document.querySelectorAll('.reveal-form').forEach((form) => {
    const code = form.querySelector('.secret');
    const show = form.querySelector('[data-mode="show"]');
    let hideTimer = 0;
    const hide = () => {
      clearTimeout(hideTimer);
      hideTimer = 0;
      morph(code, '••••••••••');
      morph(show, 'Anzeigen', 'eye');
    };
    form.addEventListener('submit', async (ev) => {
      const mode = (ev.submitter && ev.submitter.dataset.mode) || 'show';
      ev.preventDefault();
      if (mode === 'show' && hideTimer) { hide(); return; }
      const res = await fetch(form.action, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(new FormData(form)),
        credentials: 'same-origin',
      }).catch(() => null);
      if (!res) { window.alert('Keine Verbindung zur Website. Versuche es nochmals.'); return; }
      if (res.status === 401) { window.location.reload(); return; } // Speicher wieder gesperrt
      if (!res.ok) return;
      const data = await res.json();
      if (mode === 'copy') {
        const ok = await copyText(data.secret);
        morph(ev.submitter, ok ? 'Kopiert' : 'Fehler', ok ? 'check' : 'cross');
        setTimeout(() => morph(ev.submitter, 'Kopieren', 'copy'), 2500);
      } else {
        morph(code, data.secret);
        morph(show, 'Verbergen', 'eye-off');
        clearTimeout(hideTimer);
        hideTimer = setTimeout(hide, 30000); // nach 30 s wieder verbergen
      }
    });
  });
  document.querySelectorAll('.copy-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const ok = await copyText(btn.dataset.copy);
      const icon = btn.querySelector('.icon');
      swapIcon(icon, ok ? 'check' : 'cross');
      setTimeout(() => swapIcon(icon, 'copy'), 2000);
    });
  });

  // «Wer zahlt zurück?» nur bei privat ausgelegten Ausgaben zeigen
  const refundBox = document.querySelector('[data-show-for-paid="privat"]');
  if (refundBox) {
    const updateRefund = () => {
      const p = document.querySelector('input[name="paid_by"]:checked');
      refundBox.hidden = !p || p.value !== 'privat';
    };
    document.querySelectorAll('input[name="paid_by"]').forEach((r) => r.addEventListener('change', updateRefund));
    updateRefund();
  }

  // Rückerstattungen eines Events: Betrag im Knopf an die Auswahl anpassen
  document.querySelectorAll('form[data-refund-form]').forEach((form) => {
    const boxes = [...form.querySelectorAll('input[type="checkbox"][name="ids"]')];
    const out = form.querySelector('[data-refund-sum]');
    if (!boxes.length || !out) return;
    const all = out.textContent;
    const button = out.closest('button');
    const label = button.firstChild.textContent.trim();
    const update = () => {
      const on = boxes.filter((b) => b.checked);
      const cents = on.reduce((s, b) => s + Number(b.dataset.cents), 0);
      const full = on.length === boxes.length;
      button.disabled = !on.length;
      morph(button, full ? label : `${on.length} von ${boxes.length} bestätigen`, undefined, () => {
        out.textContent = full ? all : `(CHF ${(cents / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, '’')})`;
      });
    };
    boxes.forEach((b) => b.addEventListener('change', update));
    update();
  });

  // Quittungen prüfen: alle auswählen, Summe anzeigen, vor dem Genehmigen nachfragen
  const review = document.getElementById('review-form');
  if (review) {
    const boxes = [...review.querySelectorAll('input[name="ids"]')];
    const sum = document.getElementById('review-sum');
    const submit = document.getElementById('review-submit');
    const chf = (c) => 'CHF ' + (c / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, '’');
    const selected = () => boxes.filter((b) => b.checked);
    const total = () => selected().reduce((s, b) => s + Number(b.dataset.cents), 0);
    const refresh = () => {
      const n = selected().length;
      morph(sum, n ? `${n} ausgewählt · ${chf(total())}` : 'Noch nichts ausgewählt');
      submit.disabled = !n;
      review.querySelectorAll('.review-group').forEach((g) => {
        const own = [...g.querySelectorAll('input[name="ids"]')];
        morph(g.querySelector('.review-all'), own.every((b) => b.checked) ? 'Auswahl aufheben' : 'Alle auswählen');
      });
    };
    review.querySelectorAll('.review-group').forEach((g) => {
      const btn = g.querySelector('.review-all');
      btn.hidden = false;
      btn.addEventListener('click', () => {
        const own = [...g.querySelectorAll('input[name="ids"]')];
        const on = !own.every((b) => b.checked);
        own.forEach((b) => { b.checked = on; });
        refresh();
      });
    });
    boxes.forEach((b) => b.addEventListener('change', refresh));
    review.addEventListener('submit', (ev) => {
      const all = review.querySelector('input[name="refund_all"]:checked');
      const missing = selected().some((b) => b.dataset.private === '1' && !all && !review.querySelector(`select[name="refund_${b.value}"]`).value);
      if (missing) {
        ev.preventDefault();
        window.alert('Bitte wähle unten, wer die privaten Auslagen zurückzahlt: der Verein oder die Schule.');
        return;
      }
      const n = selected().length;
      if (!window.confirm(`${n === 1 ? 'Eine Quittung' : n + ' Quittungen'} über ${chf(total())} genehmigen?`)) ev.preventDefault();
    });
    refresh();
  }

  // Benutzer-Formular: Ämter und Admin nur bei Vorstandskonten
  const accountRadios = document.querySelectorAll('input[name="account_type"]');
  if (accountRadios.length) {
    const updateAccount = () => {
      const c = document.querySelector('input[name="account_type"]:checked');
      const type = c ? c.value : 'vorstand';
      document.querySelectorAll('[data-account]').forEach((el) => { el.hidden = !el.dataset.account.split(' ').includes(type); });
    };
    accountRadios.forEach((r) => r.addEventListener('change', updateAccount));
    updateAccount();
  }

  // Quittungen und Dokumente: HEIC-Fotos vom iPhone in JPG umwandeln, sonst sehen andere sie nicht
  document.querySelectorAll('input[data-photo-jpg]').forEach((input) => {
    input.addEventListener('change', async () => {
      const file = input.files[0];
      if (!file || !(/\.hei[cf]$/i.test(file.name) || /^image\/hei[cf]/.test(file.type))) return;
      const button = input.form.querySelector('button[type="submit"]');
      button.disabled = true;
      try {
        const img = await createImageBitmap(file);
        const f = Math.min(1, 2400 / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * f);
        canvas.height = Math.round(img.height * f);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        img.close();
        const blob = await new Promise((resolve, reject) => { canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Kein Bild'))), 'image/jpeg', 0.88); });
        const dt = new DataTransfer();
        dt.items.add(new File([blob], file.name.replace(/\.[^.]*$/, '') + '.jpg', { type: 'image/jpeg' }));
        input.files = dt.files;
      } catch {
        input.value = '';
        window.alert(`Dein Browser kann «${file.name}» nicht umwandeln. Speichere das Foto als JPG oder mach davon einen Screenshot, und lade das hoch.`);
      }
      button.disabled = false;
    });
  });

  // Fotos vor dem Hochladen im Browser verkleinern (spart Zeit und entfernt den Aufnahmeort)
  document.querySelectorAll('form[data-resize-photos]').forEach((form) => {
    const input = form.querySelector('input[type="file"]');
    const button = form.querySelector('button[type="submit"]');
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (!input.files.length || button.disabled) return;
      const reset = busy(button);
      const failed = [];
      const dt = new DataTransfer();
      button.disabled = true;
      let n = 0;
      for (const file of input.files) {
        morph(button, `Verkleinere ${++n} von ${input.files.length} …`);
        try {
          const img = await createImageBitmap(file);
          const f = Math.min(1, (Number(form.dataset.resizePhotos) || 1600) / Math.max(img.width, img.height));
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(img.width * f);
          canvas.height = Math.round(img.height * f);
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          img.close();
          const blob = await new Promise((r) => { canvas.toBlob(r, 'image/jpeg', 0.82); });
          dt.items.add(new File([blob], file.name.replace(/\.[^.]*$/, '') + '.jpg', { type: 'image/jpeg' }));
        } catch { failed.push(file.name); }
      }
      button.disabled = false;
      if (failed.length) window.alert(`Diese Dateien kann dein Browser nicht als Foto lesen: ${failed.join(', ')}. Speichere sie als JPG und versuche es nochmals.`);
      if (!dt.files.length) { reset(); return; }
      input.files = dt.files;
      button.disabled = true;
      morph(button, 'Lade hoch …');
      window.addEventListener('pageshow', () => { button.disabled = false; reset(); }, { once: true }); // mit «Zurück» wieder hier
      form.submit();
    });
  });

  // Fotos des Vorstands: Ausschnitt wählen. Hochgeladen werden der Ausschnitt und bei neuen Fotos auch das ganze Foto.
  const cropDialog = document.getElementById('crop-dialog');
  if (cropDialog) {
    const MAX_ZOOM = 5;
    const form = cropDialog.querySelector('form');
    const canvas = form.querySelector('canvas');
    const ctx = canvas.getContext('2d');
    const range = form.querySelector('input[type="range"]');
    const save = form.querySelector('button[type="submit"]');
    let img = null; // ganzes Foto
    let isNew = false;
    let view = { x: 0, y: 0, size: 1 }; // Ausschnitt in Bildpunkten des Fotos
    const shorter = () => Math.min(img.width, img.height);

    /** Zeichnet einen Teil des Fotos auf eine Leinwand. */
    const paint = (target, sx, sy, sw, sh) => {
      const c = target.getContext('2d');
      c.imageSmoothingQuality = 'high';
      c.fillStyle = '#fff';
      c.fillRect(0, 0, target.width, target.height);
      c.drawImage(img, sx, sy, sw, sh, 0, 0, target.width, target.height);
    };
    const draw = () => {
      const w = canvas.width;
      paint(canvas, view.x, view.y, view.size, view.size);
      ctx.fillStyle = 'rgba(0, 15, 49, .55)';
      ctx.beginPath();
      ctx.rect(0, 0, w, w);
      ctx.arc(w / 2, w / 2, w / 2 - 2, 0, 2 * Math.PI);
      ctx.fill('evenodd');
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(w / 2, w / 2, w / 2 - 2, 0, 2 * Math.PI);
      ctx.stroke();
    };
    const setView = (x, y, size) => {
      const s = Math.min(shorter(), Math.max(shorter() / MAX_ZOOM, size));
      view = { x: Math.min(img.width - s, Math.max(0, x)), y: Math.min(img.height - s, Math.max(0, y)), size: s };
      range.value = shorter() / s;
      draw();
    };
    /** Vergrössern, dabei bleibt der Punkt (px, py) der Leinwand (0 bis 1) an seiner Stelle. */
    const zoomTo = (size, px = 0.5, py = 0.5) => {
      const s = Math.min(shorter(), Math.max(shorter() / MAX_ZOOM, size));
      setView(view.x + px * (view.size - s), view.y + py * (view.size - s), s);
    };
    const toBlob = (sx, sy, sw, sh, width, height) => {
      const c = document.createElement('canvas');
      c.width = Math.round(width);
      c.height = Math.round(height);
      paint(c, sx, sy, sw, sh);
      return new Promise((resolve, reject) => { c.toBlob((b) => (b ? resolve(b) : reject(new Error('Kein Bild'))), 'image/jpeg', 0.88); });
    };

    const open = async (row, blob, { source = '', crop = '' } = {}) => {
      const loaded = await createImageBitmap(blob);
      if (img) img.close();
      img = loaded;
      isNew = !source;
      form.action = row.action;
      form.elements.source.value = source;
      cropDialog.querySelector('h2').textContent = `Foto von ${row.dataset.portrait} zuschneiden`;
      const c = crop.split(' ').map(Number);
      cropDialog.showModal();
      // Ohne gespeicherten Ausschnitt: ganze Breite, oben beginnend (so wurden die Fotos bisher gezeigt)
      if (c.length === 3) setView(c[0] * img.width, c[1] * img.height, c[2] * shorter());
      else setView((img.width - shorter()) / 2, 0, shorter());
    };

    document.querySelectorAll('form[data-portrait]').forEach((row) => {
      const input = row.querySelector('input[type="file"]');
      const cropButton = row.querySelector('[data-crop-source]');
      input.hidden = true;
      row.addEventListener('submit', (ev) => ev.preventDefault());
      row.querySelector('button[type="submit"]').addEventListener('click', (ev) => { ev.preventDefault(); input.click(); });
      input.addEventListener('change', async () => {
        const file = input.files[0];
        if (!file) return;
        try { await open(row, file); } catch {
          window.alert(`Dein Browser kann «${file.name}» nicht als Foto lesen. Speichere es als JPG und versuche es nochmals.`);
        }
        input.value = ''; // damit dasselbe Foto nochmals gewählt werden kann
      });
      if (!cropButton) return;
      cropButton.hidden = false;
      cropButton.addEventListener('click', async () => {
        const { cropSource: source, crop } = cropButton.dataset;
        cropButton.disabled = true;
        try {
          const res = await fetch(`/fotos/${source}`);
          if (!res.ok) throw new Error(String(res.status));
          await open(row, await res.blob(), { source, crop });
        } catch { window.alert('Das Foto konnte nicht geladen werden. Lade die Seite neu und versuche es nochmals.'); }
        cropButton.disabled = false;
      });
    });

    // Verschieben mit Maus oder Finger, Vergrössern mit zwei Fingern, Mausrad oder Regler
    const pointers = new Map();
    const at = (ev) => {
      const r = canvas.getBoundingClientRect();
      return { x: (ev.clientX - r.left) / r.width, y: (ev.clientY - r.top) / r.height };
    };
    const grip = () => {
      const p = [...pointers.values()];
      const b = p[1] || p[0];
      return { x: (p[0].x + b.x) / 2, y: (p[0].y + b.y) / 2, dist: Math.hypot(p[0].x - b.x, p[0].y - b.y) };
    };
    canvas.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || pointers.size === 2) return;
      canvas.setPointerCapture(ev.pointerId);
      pointers.set(ev.pointerId, at(ev));
    });
    canvas.addEventListener('pointermove', (ev) => {
      if (!pointers.has(ev.pointerId)) return;
      const before = grip();
      pointers.set(ev.pointerId, at(ev));
      const now = grip();
      setView(view.x + (before.x - now.x) * view.size, view.y + (before.y - now.y) * view.size, view.size);
      if (before.dist && now.dist) zoomTo(view.size * before.dist / now.dist, now.x, now.y);
    });
    ['pointerup', 'pointercancel'].forEach((type) => canvas.addEventListener(type, (ev) => pointers.delete(ev.pointerId)));
    canvas.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      const p = at(ev);
      zoomTo(view.size * (ev.deltaY > 0 ? 1.08 : 1 / 1.08), p.x, p.y);
    }, { passive: false });
    range.addEventListener('input', () => zoomTo(shorter() / Number(range.value)));
    canvas.addEventListener('keydown', (ev) => {
      const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[ev.key];
      if (!step) return;
      ev.preventDefault();
      setView(view.x + step[0] * view.size * 0.03, view.y + step[1] * view.size * 0.03, view.size);
    });

    form.querySelector('[data-crop-cancel]').addEventListener('click', () => cropDialog.close());
    cropDialog.addEventListener('close', () => pointers.clear());
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (save.disabled) return;
      save.disabled = true;
      const reset = busy(save, 'Speichere …');
      try {
        const { x, y, size } = view;
        const side = Math.min(600, size);
        const dt = new DataTransfer();
        const add = (blob, name) => dt.items.add(new File([blob], name, { type: 'image/jpeg' }));
        add(await toBlob(x, y, size, size, side, side), 'ausschnitt.jpg');
        if (isNew) {
          const f = Math.min(1, 1600 / Math.max(img.width, img.height));
          add(await toBlob(0, 0, img.width, img.height, img.width * f, img.height * f), 'foto.jpg');
        }
        form.elements.crop.value = [x / img.width, y / img.height, size / shorter()].map((v) => v.toFixed(5)).join(' ');
        form.elements.files.files = dt.files;
        form.submit();
      } catch {
        window.alert('Das Foto konnte nicht zugeschnitten werden. Versuche es mit einem anderen Foto.');
        save.disabled = false;
        reset();
      }
    });
  }

  // Wahl-Formular: nur die passenden Felder zeigen
  const voteRadios = document.querySelectorAll('[data-toggle-kind], [data-toggle-mode]');
  if (voteRadios.length) {
    const updateVote = () => {
      const kind = document.querySelector('[data-toggle-kind]:checked')?.value;
      const mode = document.querySelector('[data-toggle-mode]:checked')?.value;
      document.querySelectorAll('[data-kind]').forEach((el) => { el.hidden = el.dataset.kind !== kind || (el.dataset.mode && el.dataset.mode !== mode); });
    };
    voteRadios.forEach((r) => r.addEventListener('change', updateVote));
    updateVote();
  }

  // Budget-Formular: Event- oder Semesterfeld je nach Auswahl zeigen
  const scopeRadios = document.querySelectorAll('input[name="scope"]');
  if (scopeRadios.length) {
    const updateScope = () => {
      const checked = document.querySelector('input[name="scope"]:checked');
      document.querySelectorAll('[data-scope]').forEach((el) => {
        el.hidden = !checked || el.dataset.scope !== checked.value;
      });
    };
    scopeRadios.forEach((r) => r.addEventListener('change', updateScope));
    updateScope();
  }

  // Felder je nach Art (Ausgabe/Einnahme) zeigen. Versteckte Felder werden auch deaktiviert,
  // damit sie nicht mitgeschickt werden (z.B. die Status-Auswahl bei Ausgaben des Quästors).
  const kindRadios = document.querySelectorAll('input[name="kind"]');
  const kindDependent = document.querySelectorAll('[data-show-for]');
  if (kindDependent.length) {
    const update = () => {
      const checked = document.querySelector('input[name="kind"]:checked');
      const kind = checked ? checked.value : 'ausgabe';
      kindDependent.forEach((el) => {
        const hide = el.dataset.showFor !== kind;
        el.hidden = hide;
        el.querySelectorAll('input, select, textarea').forEach((i) => { i.disabled = hide; });
      });
    };
    kindRadios.forEach((r) => r.addEventListener('change', update));
    update();
  }

  // Unterschrift unter der Abrechnung: im Feld zeichnen (Finger, Stift oder Maus). Gesendet werden nur die Punkte der Linie.
  document.querySelectorAll('form[data-sign-form]').forEach((form) => {
    const pad = form.querySelector('svg');
    const path = pad.querySelector('path');
    const field = form.querySelector('input[name="drawing"]');
    const button = form.querySelector('button[type="submit"]');
    const { width, height } = pad.viewBox.baseVal;
    let strokes = [];
    let active = null;
    const draw = () => {
      path.setAttribute('d', strokes.map((s) => `M${s[0].join(' ')}L${(s.length > 1 ? s.slice(1) : s).map((p) => p.join(' ')).join(' ')}`).join(''));
      field.value = strokes.map((s) => s.map((p) => p.join(',')).join(' ')).join(';');
      button.disabled = strokes.reduce((n, s) => n + s.length, 0) < 5;
    };
    const add = (ev) => {
      const r = pad.getBoundingClientRect();
      const clamp = (v, max) => Math.round(Math.min(max, Math.max(0, v)));
      const p = [clamp((ev.clientX - r.left) / r.width * width, width), clamp((ev.clientY - r.top) / r.height * height, height)];
      const last = active[active.length - 1];
      // Punkte, die fast aufeinander liegen, weglassen
      if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= 2) active.push(p);
    };
    pad.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || active) return;
      ev.preventDefault();
      pad.setPointerCapture(ev.pointerId);
      active = [];
      strokes.push(active);
      add(ev);
      draw();
    });
    pad.addEventListener('pointermove', (ev) => {
      if (!active || !pad.hasPointerCapture(ev.pointerId)) return;
      (ev.getCoalescedEvents?.() || []).concat(ev).forEach(add);
      draw();
    });
    ['pointerup', 'pointercancel'].forEach((type) => pad.addEventListener(type, () => { active = null; }));
    form.querySelector('[data-sign-clear]').addEventListener('click', () => { strokes = []; active = null; draw(); });
    draw();
  });

  // Schlussabrechnung: «Drucken / als PDF speichern»
  document.querySelectorAll('[data-print]').forEach((b) => b.addEventListener('click', () => window.print()));

  keepDrafts();
});
