'use strict';
// Kleine Verbesserungen im Browser. Die Seite funktioniert auch ohne JavaScript.

document.addEventListener('DOMContentLoaded', () => {
  // Sicherheitsabfrage vor Löschen/Schliessen
  document.querySelectorAll('form[data-confirm]').forEach((form) => {
    form.addEventListener('submit', (ev) => {
      if (!window.confirm(form.dataset.confirm)) ev.preventDefault();
    });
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

  // Rückerstattungs-Checkbox nur bei Ausgaben zeigen
  const kindRadios = document.querySelectorAll('input[name="kind"]');
  const reimburse = document.querySelector('[data-show-for="ausgabe"]');
  if (kindRadios.length && reimburse) {
    const update = () => {
      const checked = document.querySelector('input[name="kind"]:checked');
      reimburse.hidden = checked && checked.value !== 'ausgabe';
    };
    kindRadios.forEach((r) => r.addEventListener('change', update));
    update();
  }
});
