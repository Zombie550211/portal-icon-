/* Utilidades compartidas por todas las páginas del portal.
   Regla: todo texto que viene de la BD o de un PDF se pinta con textContent
   (la función el() lo hace con la opción `text`), nunca con innerHTML. */
(() => {
  'use strict';

  const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio',
    'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
  const PAGINAS = /^(index|recibos|facturacion|usuarios)\.html$/;

  const $ = (sel, raiz = document) => raiz.querySelector(sel);

  // Sin transiciones entre páginas (View Transitions) se usa una entrada simple en CSS.
  if (!('onpagereveal' in window)) document.documentElement.classList.add('sin-vt');

  // Quién es el usuario, recordado en esta pestaña para pintar la barra antes del primer
  // render (ver el final del archivo). Solo nombre, rol y empresa; la sesión se comprueba igual.
  const CLAVE_YO = 'portal-yo';
  const firmaYo = (yo) => JSON.stringify({ nombre: yo.nombre, rol: yo.rol, empresa: yo.empresa });
  function leerYo() {
    try { return JSON.parse(sessionStorage.getItem(CLAVE_YO)); } catch (_) { return null; }
  }
  function guardarYo(yo) {
    try {
      if (yo) sessionStorage.setItem(CLAVE_YO, firmaYo(yo)); else sessionStorage.removeItem(CLAVE_YO);
    } catch (_) { /* almacenamiento bloqueado: la barra se pinta tras la comprobación */ }
  }

  function el(tag, attrs = {}, ...hijos) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const h of hijos) if (h != null) n.append(h);
    return n;
  }

  function icono(id) {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('aria-hidden', 'true');
    const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    u.setAttribute('href', `img/iconos.svg#${id}`);
    s.append(u);
    return s;
  }

  const paginaActual = () => window.location.pathname.split('/').pop() || 'index.html';

  function irAlLogin() {
    guardarYo(null);
    const volver = paginaActual();
    window.location.href = `login.html${PAGINAS.test(volver) ? `?volver=${volver}` : ''}`;
  }

  // Rutas relativas: funcionan igual en local (/) y detrás de nginx (/portal/).
  async function api(url, { json, ...opciones } = {}) {
    if (json !== undefined) {
      opciones.body = JSON.stringify(json);
      opciones.headers = { 'Content-Type': 'application/json', ...(opciones.headers || {}) };
    }
    const r = await fetch(url, { credentials: 'same-origin', ...opciones });
    if (r.status === 401 && !url.includes('auth/login')) {
      irAlLogin();
      throw new Error('La sesión caducó');
    }
    if (!r.ok) {
      let msg = `Error ${r.status}`;
      try {
        const j = await r.json();
        if (typeof j.detail === 'string') msg = j.detail;
        else if (Array.isArray(j.detail)) msg = 'Revisa los datos del formulario';
      } catch (_) { /* respuesta sin JSON */ }
      const e = new Error(msg);
      e.status = r.status;
      throw e;
    }
    return r.json();
  }

  let avisoTimer;
  function avisar(texto) {
    let a = $('#aviso');
    if (!a) { a = el('div', { id: 'aviso', class: 'aviso', role: 'status' }); document.body.append(a); }
    a.textContent = texto;
    a.hidden = false;
    clearTimeout(avisoTimer);
    avisoTimer = setTimeout(() => { a.hidden = true; }, 4500);
  }

  // ---------- formatos ----------
  const dinero = (centavos) => usd.format(centavos / 100);
  const fechaCorta = (iso) => { const [a, m, d] = iso.split('-'); return `${d}/${m}/${a}`; };
  const fechaLarga = (iso) => { const [a, m, d] = iso.split('-').map(Number); return `${d} de ${MESES[m - 1]} de ${a}`; };
  const nombreMes = (aaaamm) => MESES[Number(aaaamm.slice(5, 7)) - 1];
  const fechaHora = (isoUtc) => new Date(isoUtc).toLocaleString('es', {
    timeZone: Portal.zona, dateStyle: 'short', timeStyle: 'short' });

  /** '1234.5' → 123450 centavos, sin pasar por float. null si no es válido. */
  function aCentavos(texto) {
    const s = String(texto ?? '').trim().replace(',', '.');
    const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(s);
    if (!m) return null;
    const c = Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0'));
    return c > 0 ? c : null;
  }
  const centavosATexto = (c) => `${Math.floor(c / 100)}.${String(c % 100).padStart(2, '0')}`;

  // ---------- página con sesión ----------
  /** Comprueba la sesión, pinta la barra y devuelve el usuario. Redirige si no hay sesión. */
  async function iniciarPagina({ soloAdmin = false } = {}) {
    let yo;
    try {
      [yo] = await Promise.all([api('api/auth/yo'), cargarPortal()]);
    } catch (e) {
      if (e.status !== 401) avisar(`No se pudo conectar con el portal: ${e.message}`);
      throw e;
    }
    if (soloAdmin && yo.rol !== 'admin') { window.location.replace('index.html'); throw new Error('Solo admin'); }
    const previo = leerYo();
    if (!previo || firmaYo(previo) !== firmaYo(yo) || !$('.barra')) pintarNav(yo);
    guardarYo(yo);
    document.body.classList.remove('cargando');
    return yo;
  }

  async function cargarPortal() {
    const p = await api('api/portal');
    Portal.empresa = p.empresa;
    Portal.zona = p.zona_horaria;
    Portal.hoy = p.hoy;
    return p;
  }

  const iniciales = (nombre) => String(nombre || '?').trim().split(/\s+/).slice(0, 2)
    .map((p) => p[0]).join('').toUpperCase();

  /** Barra superior. En el móvil los enlaces y el usuario van en un menú de hamburguesa. */
  function pintarNav(yo) {
    const actual = paginaActual();
    const enlaces = [['index.html', 'i-home', 'Inicio'], ['recibos.html', 'i-doc', 'Recibos de Google Ads']];
    if (yo.rol === 'admin') enlaces.push(['facturacion.html', 'i-table', 'Facturación'], ['usuarios.html', 'i-users', 'Usuarios']);

    const salir = el('button', { class: 'barra-salir', type: 'button', title: 'Cerrar sesión' },
      icono('i-out'), el('span', { text: 'Cerrar sesión' }));
    salir.addEventListener('click', async () => {
      guardarYo(null);
      try { await api('api/auth/logout', { method: 'POST' }); } finally { window.location.href = 'login.html'; }
    });

    const boton = el('button', { class: 'barra-boton', type: 'button', 'aria-controls': 'barra-menu',
      'aria-expanded': 'false', 'aria-label': 'Abrir menú' }, icono('i-menu'));
    const barra = el('header', { class: 'barra' },
      el('div', { class: 'barra-interior' },
        el('a', { class: 'barra-marca', href: 'index.html' },
          el('span', { class: 'marca-icono' }, icono('i-doc')),
          el('span', {}, el('strong', { text: yo.empresa }), el('small', { text: 'Pagos de Google Ads' }))),
        boton,
        el('div', { class: 'barra-menu', id: 'barra-menu' },
          el('nav', { class: 'barra-enlaces', 'aria-label': 'Principal' }, ...enlaces.map(([href, ico, texto]) =>
            el('a', { href, 'aria-current': href === actual ? 'page' : null },
              // Fondo de la pestaña activa: es lo que se desliza de una pestaña a otra al navegar.
              href === actual ? el('span', { class: 'pestana-fondo', 'aria-hidden': 'true' }) : null,
              icono(ico), el('span', { text: texto })))),
          el('div', { class: 'barra-usuario' },
            el('span', { class: 'avatar', 'aria-hidden': 'true', text: iniciales(yo.nombre) }),
            el('span', { class: 'barra-quien' }, el('strong', { text: yo.nombre }), el('small', { text: yo.rol })),
            salir))));

    const abrir = (si) => {
      barra.classList.toggle('abierta', si);
      boton.setAttribute('aria-expanded', String(si));
      boton.setAttribute('aria-label', si ? 'Cerrar menú' : 'Abrir menú');
      boton.firstChild.firstChild.setAttribute('href', `img/iconos.svg#${si ? 'i-x' : 'i-menu'}`);
    };
    boton.addEventListener('click', () => abrir(!barra.classList.contains('abierta')));
    document.addEventListener('click', (e) => { if (!barra.contains(e.target)) abrir(false); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && barra.classList.contains('abierta')) { abrir(false); boton.focus(); }
    });
    window.matchMedia('(min-width: 901px)').addEventListener('change', (m) => { if (m.matches) abrir(false); });

    $('.barra')?.remove();
    document.body.prepend(barra);
    document.body.classList.add('con-barra');
  }

  // Botón .ver-clave junto a un input de contraseña: muestra u oculta lo escrito.
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('.ver-clave');
    if (!b) return;
    const input = b.parentElement.querySelector('input');
    const ver = input.type === 'password';
    input.type = ver ? 'text' : 'password';
    b.setAttribute('aria-pressed', String(ver));
    b.setAttribute('aria-label', ver ? 'Ocultar contraseña' : 'Mostrar contraseña');
    b.querySelector('use').setAttribute('href', `img/iconos.svg#${ver ? 'i-eye-off' : 'i-eye'}`);
    input.focus();
  });

  function colorCuenta(nodo, color) {
    // Solo colores hexadecimales: el valor viene de la API y va a una variable CSS.
    if (/^#[0-9a-f]{3,8}$/i.test(color || '')) nodo.style.setProperty('--c', color);
    return nodo;
  }

  window.Portal = {
    $, el, icono, api, avisar, dinero, fechaCorta, fechaLarga, fechaHora, nombreMes,
    aCentavos, centavosATexto, iniciarPagina, cargarPortal, colorCuenta, irAlLogin,
    PAGINAS, empresa: '', zona: 'UTC', hoy: '',
  };

  // Navegando dentro del portal ya se sabe quién es: la barra se pinta ya, antes del primer
  // render, y la transición entre páginas la encuentra en su sitio. Si la sesión caducó,
  // iniciarPagina lleva al login como siempre.
  const previo = document.body.classList.contains('cargando') && leerYo();
  if (previo) {
    pintarNav(previo);
    document.body.classList.remove('cargando');
  }
})();
