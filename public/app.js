'use strict';
// Kleine Verbesserungen im Browser. Die Seite funktioniert auch ohne JavaScript.

document.addEventListener('DOMContentLoaded', () => {
  // Sicherheitsabfrage vor Löschen/Schliessen
  document.querySelectorAll('form[data-confirm]').forEach((form) => {
    form.addEventListener('submit', (ev) => {
      if (!window.confirm(form.dataset.confirm)) ev.preventDefault();
    });
  });

  // Nur einmal absenden: Knopf sperren und Text wechseln
  document.querySelectorAll('form[data-once]').forEach((form) => {
    const button = form.querySelector('button[type="submit"]');
    const label = button.textContent;
    form.addEventListener('submit', () => { button.disabled = true; button.textContent = form.dataset.once; });
    // Mit «Zurück» wieder auf der Seite: Knopf freigeben
    window.addEventListener('pageshow', () => { button.disabled = false; button.textContent = label; });
  });

  // Auswahlfelder, die sofort absenden (z.B. Konto wechseln)
  document.querySelectorAll('select[data-autosubmit]').forEach((sel) => {
    sel.addEventListener('change', () => sel.form.submit());
  });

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
        stateInput.value = data.on ? '0' : '1';
        const meta = li.querySelector(form.dataset.meta);
        if (meta) meta.textContent = data.meta || '';
        Object.entries(data.counters || {}).forEach(([id, value]) => {
          const el = document.getElementById(id);
          if (!el) return;
          if (el.tagName === 'METER') el.value = value;
          else el.textContent = value;
        });
        if (search && search.value) { search.value = ''; search.dispatchEvent(new Event('input')); search.focus(); }
      } catch (err) {
        // Fallback: normales Absenden (zeigt auch Fehlermeldungen an)
        form.submit();
      } finally {
        btn.disabled = false;
      }
    });
  });

  // Passwort-Speicher: anzeigen / kopieren (wird serverseitig protokolliert)
  const copyText = async (text) => {
    try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
  };
  document.querySelectorAll('.reveal-form').forEach((form) => {
    form.addEventListener('submit', async (ev) => {
      const mode = (ev.submitter && ev.submitter.dataset.mode) || 'show';
      ev.preventDefault();
      const res = await fetch(form.action, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(new FormData(form)),
        credentials: 'same-origin',
      });
      if (res.status === 401) { window.location.reload(); return; } // Speicher wieder gesperrt
      if (!res.ok) return;
      const data = await res.json();
      const code = form.querySelector('.secret');
      if (mode === 'copy') {
        const ok = await copyText(data.secret);
        ev.submitter.textContent = ok ? 'Kopiert ✓' : 'Fehler';
        setTimeout(() => { ev.submitter.textContent = 'Kopieren'; }, 2000);
      } else {
        code.textContent = data.secret;
        setTimeout(() => { code.textContent = '••••••••••'; }, 30000); // nach 30 s wieder verbergen
      }
    });
  });
  document.querySelectorAll('.copy-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const ok = await copyText(btn.dataset.copy);
      btn.textContent = ok ? '✓' : '⧉';
      setTimeout(() => { btn.textContent = '⧉'; }, 1500);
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
    const label = button.firstChild.textContent;
    const update = () => {
      const on = boxes.filter((b) => b.checked);
      const cents = on.reduce((s, b) => s + Number(b.dataset.cents), 0);
      const full = on.length === boxes.length;
      button.disabled = !on.length;
      button.firstChild.textContent = full ? label : `${on.length} von ${boxes.length} bestätigen `;
      out.textContent = full ? all : `(CHF ${(cents / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, '’')})`;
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
      sum.textContent = n ? `${n} ausgewählt · ${chf(total())}` : 'Noch nichts ausgewählt';
      submit.disabled = !n;
      review.querySelectorAll('.review-group').forEach((g) => {
        const own = [...g.querySelectorAll('input[name="ids"]')];
        g.querySelector('.review-all').textContent = own.every((b) => b.checked) ? 'Auswahl aufheben' : 'Alle auswählen';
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

  // Fotos vor dem Hochladen im Browser verkleinern (spart Zeit und entfernt den Aufnahmeort)
  document.querySelectorAll('form[data-resize-photos]').forEach((form) => {
    const input = form.querySelector('input[type="file"]');
    const button = form.querySelector('button[type="submit"]');
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (!input.files.length || button.disabled) return;
      const label = button.textContent;
      const failed = [];
      const dt = new DataTransfer();
      button.disabled = true;
      let n = 0;
      for (const file of input.files) {
        button.textContent = `Verkleinere ${++n} von ${input.files.length} …`;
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
      button.textContent = label;
      if (failed.length) window.alert(`Diese Dateien kann dein Browser nicht als Foto lesen: ${failed.join(', ')}. Speichere sie als JPG und versuche es nochmals.`);
      if (!dt.files.length) return;
      input.files = dt.files;
      button.disabled = true;
      button.textContent = 'Lade hoch …';
      form.submit();
    });
  });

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
});
