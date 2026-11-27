(() => {
  'use strict';
  const P = window.Portal;
  const { $, el, icono } = P;
  let yo = null;
  let editando = null; // usuario al que se le cambia la contraseña

  // Mismos tonos que los KPI del inicio; cada usuario conserva el suyo (según su id).
  const TONOS = [['#007098', '#30a0c8'], ['#005f82', '#4f9dbd'], ['#176e8d', '#6cbfe0'], ['#3a464e', '#62707a'], ['#15803d', '#16a34a']];
  const iniciales = (nombre) => String(nombre || '?').trim().split(/\s+/).slice(0, 2).map((p) => p[0]).join('').toUpperCase();

  async function cargar() {
    const usuarios = await P.api('api/usuarios');
    $('#usuarios').replaceChildren(...usuarios.map(fila));
    const activos = usuarios.filter((u) => u.activo).length;
    const admins = usuarios.filter((u) => u.activo && u.rol === 'admin').length;
    $('#lista-resumen').textContent = `${activos} activo${activos === 1 ? '' : 's'} · ${admins} admin${admins === 1 ? '' : 's'}`
      + ' · desactivar o cambiar la contraseña cierra sus sesiones';
  }

  function fila(u) {
    const esYo = u.id === yo.id;
    const rol = el('select', { 'aria-label': `Rol de ${u.username}` },
      el('option', { value: 'usuario', text: 'Usuario' }), el('option', { value: 'admin', text: 'Admin' }));
    rol.value = u.rol;
    rol.addEventListener('change', async () => {
      if (!window.confirm(`¿Cambiar el rol de ${u.username} a «${rol.value}»?`)) { rol.value = u.rol; return; }
      await cambiar(u, { rol: rol.value }, `Rol de ${u.username} cambiado.`).catch(() => { rol.value = u.rol; });
    });

    const estado = !u.activo ? el('span', { class: 'pill pill-no', text: 'Inactivo' })
      : u.bloqueado ? el('span', { class: 'pill pill-alerta', text: 'Bloqueado 15 min', title: 'Demasiados intentos fallidos' })
        : el('span', { class: 'pill pill-ok', text: 'Activo' });

    const activar = el('button', { type: 'button', class: `btn btn-chico ${u.activo ? 'btn-peligro' : 'btn-secundario'}`,
      disabled: esYo, title: esYo ? 'No puedes desactivar tu propio usuario' : null,
      text: u.activo ? 'Desactivar' : 'Activar' });
    activar.addEventListener('click', () => {
      if (u.activo && !window.confirm(`¿Desactivar a ${u.username}? Se cerrarán todas sus sesiones.`)) return;
      cambiar(u, { activo: !u.activo }, `${u.username} ${u.activo ? 'desactivado' : 'activado'}.`).catch(() => {});
    });

    const clave = el('button', { type: 'button', class: 'btn btn-chico btn-secundario' }, icono('i-key'), 'Contraseña');
    clave.addEventListener('click', () => abrirPassword(u));

    const [k, k2] = TONOS[u.id % TONOS.length];
    const avatar = el('span', { class: 'usuario-avatar', 'aria-hidden': 'true', text: iniciales(u.nombre) });
    avatar.style.setProperty('--k', k);
    avatar.style.setProperty('--k2', k2);
    return el('li', { class: `usuario${u.activo ? '' : ' inactivo'}` },
      avatar,
      el('div', { class: 'usuario-nombre' },
        el('strong', {}, u.nombre, esYo ? el('span', { class: 'tu', text: 'Tú' }) : null),
        el('small', { text: `@${u.username} · creado ${P.fechaHora(u.creado)} por ${u.creado_por}` })),
      el('div', { class: 'campo select usuario-rol' }, rol, icono('i-chev')),
      el('div', { class: 'usuario-estado' }, estado),
      el('div', { class: 'acciones' }, clave, activar));
  }

  async function cambiar(u, datos, mensaje) {
    try {
      await P.api(`api/usuarios/${u.id}`, { method: 'PATCH', json: datos });
      P.avisar(mensaje);
    } catch (e) {
      P.avisar(e.message);
      throw e;
    } finally {
      await cargar().catch(() => {});
    }
  }

  function abrirPassword(u) {
    editando = u;
    $('#mp-usuario').textContent = u.id === yo.id
      ? 'Es tu propio usuario: tendrás que volver a entrar.' : `${u.username}: se cerrarán todas sus sesiones.`;
    $('#mp-password').value = '';
    $('#mp-error').hidden = true;
    $('#modal-password').showModal();
  }

  async function guardarPassword(ev) {
    ev.preventDefault();
    const password = $('#mp-password').value;
    try {
      await P.api(`api/usuarios/${editando.id}/password`, { method: 'PUT', json: { password } });
      $('#modal-password').close();
      if (editando.id === yo.id) { window.location.href = 'login.html'; return; }
      P.avisar(`Contraseña de ${editando.username} cambiada.`);
    } catch (e) {
      $('#mp-error').textContent = e.message;
      $('#mp-error').hidden = false;
    }
  }

  async function crear(ev) {
    ev.preventDefault();
    const error = $('#n-error');
    error.hidden = true;
    const datos = {
      username: $('#n-username').value.trim(), nombre: $('#n-nombre').value.trim(),
      password: $('#n-password').value, rol: $('input[name="n-rol"]:checked').value,
    };
    if (!datos.username || !datos.nombre || datos.password.length < 10) {
      error.textContent = 'Completa usuario, nombre y una contraseña de al menos 10 caracteres.';
      error.hidden = false;
      return;
    }
    const btn = $('#n-crear');
    btn.disabled = true;
    try {
      await P.api('api/usuarios', { method: 'POST', json: datos });
      $('#form-nuevo').reset();
      P.avisar(`Usuario ${datos.username} creado.`);
      await cargar();
    } catch (e) {
      error.textContent = e.message;
      error.hidden = false;
    } finally {
      btn.disabled = false;
    }
  }

  async function iniciar() {
    try { yo = await P.iniciarPagina({ soloAdmin: true }); } catch (_) { return; }
    document.title = `Usuarios · ${yo.empresa}`;
    $('#form-nuevo').addEventListener('submit', crear);
    $('#form-password').addEventListener('submit', guardarPassword);
    const cerrar = () => $('#modal-password').close();
    $('#mp-cerrar').addEventListener('click', cerrar);
    $('#mp-cancelar').addEventListener('click', cerrar);
    try { await cargar(); } catch (e) { P.avisar(`No se pudo cargar la lista: ${e.message}`); }
  }

  iniciar();
})();
