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

  // Einchecken ohne Neuladen der Seite (wichtig am Eingang mit dem Handy)
  document.querySelectorAll('.checkin-form').forEach((form) => {
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const li = form.closest('.guest');
      const btn = form.querySelector('button');
      const presentInput = form.querySelector('input[name="present"]');
      btn.disabled = true;
      try {
        const res = await fetch(form.action, {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams(new FormData(form)),
          credentials: 'same-origin',
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        li.classList.toggle('is-present', data.present);
        btn.setAttribute('aria-pressed', data.present ? 'true' : 'false');
        presentInput.value = data.present ? '0' : '1';
        li.querySelector('.guest-meta').textContent = data.present
          ? data.checked_in_at + (data.checker ? ' · ' + data.checker : '')
          : '';
        const count = document.getElementById('present-count');
        const meter = document.getElementById('present-meter');
        if (count) count.textContent = data.present_count;
        if (meter) meter.value = data.present_count;
        if (search && search.value) { search.value = ''; search.dispatchEvent(new Event('input')); search.focus(); }
      } catch (err) {
        // Fallback: normales Absenden
        form.submit();
      } finally {
        btn.disabled = false;
      }
    });
  });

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
