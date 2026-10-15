(() => {
  'use strict';
  const { $, api, PAGINAS } = window.Portal;

  // Solo se vuelve a páginas propias (evita redirecciones abiertas).
  const volver = new URLSearchParams(window.location.search).get('volver');
  const destino = PAGINAS.test(volver || '') ? volver : 'index.html';

  api('api/portal').then((p) => {
    $('#empresa').textContent = p.empresa;
    document.title = `Entrar · ${p.empresa}`;
  }).catch(() => {});
  // Si ya hay sesión, directo al portal.
  fetch('api/auth/yo', { credentials: 'same-origin' }).then((r) => { if (r.ok) window.location.replace(destino); });

  $('#form-login').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const error = $('#error');
    const boton = $('#entrar');
    const username = $('#username').value.trim();
    const password = $('#password').value;
    if (!username || !password) {
      error.textContent = 'Escribe tu usuario y tu contraseña.';
      error.hidden = false;
      return;
    }
    boton.disabled = true;
    boton.firstChild.textContent = 'Entrando…';
    try {
      await api('api/auth/login', { method: 'POST', json: { username, password } });
      window.location.replace(destino);
    } catch (e) {
      error.textContent = e.message;
      error.hidden = false;
      $('#password').value = '';
      $('#password').focus();
    } finally {
      boton.disabled = false;
      boton.firstChild.textContent = 'Entrar';
    }
  });
})();
