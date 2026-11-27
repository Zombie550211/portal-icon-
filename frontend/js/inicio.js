(() => {
  'use strict';
  const P = window.Portal;
  const { $, el, icono } = P;

  let yo = null;
  let porClave = new Map();
  let ultimoPanel = null;

  // ---------- utilidades ----------
  const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;
  const diasDelMes = (mes) => { const [a, m] = mes.split('-').map(Number); return new Date(Date.UTC(a, m, 0)).getUTCDate(); };
  const finDeMes = (mes) => `${mes}-${String(diasDelMes(mes)).padStart(2, '0')}`;
  const enlaceRecibos = (mes, extra = {}) =>
    `recibos.html?${new URLSearchParams({ desde: `${mes}-01`, hasta: finDeMes(mes), ...extra })}`;
  const compacto = (c) => {
    const d = c / 100;
    return d >= 1000 ? `$${(d / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })}K` : `$${Math.round(d)}`;
  };

  // ---------- tooltip ----------
  const tip = () => $('#tooltip');
  function mostrarTip(texto, x, y) {
    const t = tip();
    t.textContent = texto;
    t.hidden = false;
    t.style.left = `${Math.min(x + 14, window.innerWidth - t.offsetWidth - 8)}px`;
    t.style.top = `${y + 16}px`;
  }
  const ocultarTip = () => { tip().hidden = true; };
  function iniciarTooltip() {
    document.addEventListener('pointermove', (e) => {
      if (e.target.closest?.('#area, .dona-lienzo')) return; // ECharts pone su propio globo
      const objetivo = e.target.closest?.('[data-tip]');
      if (objetivo) mostrarTip(objetivo.dataset.tip, e.clientX, e.clientY); else ocultarTip();
    });
  }

  // ---------- indicadores ----------
  function pintarMeses(p) {
    const sel = $('#mes');
    sel.replaceChildren(...p.meses.map((m) => el('option', { value: m, text: `${P.nombreMes(m)} ${m.slice(0, 4)}` })));
    sel.value = p.mes;
  }

  function pintarKpis(p) {
    $('#v-total').textContent = P.dinero(p.total_centavos);
    $('#v-ventas').textContent = p.ventas.toLocaleString('en-US');
    $('#v-costo').textContent = p.costo_por_venta_centavos != null ? P.dinero(p.costo_por_venta_centavos) : '—';
    $('#v-cpa').textContent = p.cpa_puntos_centavos != null ? P.dinero(p.cpa_puntos_centavos) : '—';
    $('#v-cpa-nota').textContent = `Inversión ÷ ${Number(p.puntos).toLocaleString('en-US')} puntos del mes`;
    // Las cifras salen de Facturación, que solo ve el admin; el resto va a los recibos del mes.
    const enlace = yo.rol === 'admin' ? `facturacion.html?mes=${p.mes}` : enlaceRecibos(p.mes);
    for (const id of ['#kpi-inversion', '#kpi-ventas', '#kpi-costo', '#kpi-cpa']) $(id).href = enlace;
  }

  // Ventas mensuales: los 12 meses que terminan en el mes elegido.
  function pintarArea(p) {
    const caja = $('#area');
    if (!caja.clientWidth) return;
    // Sin los meses vacíos del principio (antes de que hubiera datos), dejando al menos 6.
    const todos = p.ventas_mensuales || [];
    let desde = todos.findIndex((m) => m.ventas || m.inversion_centavos);
    desde = desde < 0 ? Math.max(0, todos.length - 6) : Math.min(desde, Math.max(0, todos.length - 6));
    const meses = todos.slice(desde).map((m) => ({
      ...m, etiqueta: `${P.nombreMes(m.mes).slice(0, 3)}${m.mes.endsWith('-01') ? ` ${m.mes.slice(2, 4)}` : ''}`,
      etiquetaLarga: `${P.nombreMes(m.mes)} ${m.mes.slice(0, 4)}`,
    }));
    window.GraficosInicio?.ventasMes(caja, { meses, elegido: p.mes });
    const total = meses.reduce((s, m) => s + m.ventas, 0);
    caja.setAttribute('aria-label', meses.length
      ? `Ventas por mes, ${meses[0].etiquetaLarga} a ${meses[meses.length - 1].etiquetaLarga}: ${total.toLocaleString('en-US')} en total; ${P.nombreMes(p.mes)} lleva ${p.ventas.toLocaleString('en-US')}`
      : 'Sin ventas registradas');

    const clave = (color, texto) => el('span', {}, (() => { const i = el('i'); i.style.setProperty('--s', color); return i; })(), texto);
    $('#leyenda-area').replaceChildren(
      clave('#003e55', `${P.nombreMes(p.mes)} (mes elegido)`),
      clave('#30a0c8', 'ventas del mes'),
      clave('#f59e0b', 'mejor mes'));
  }

  // ---------- dona por cuenta (ECharts, js/graficos-inicio.js) ----------
  function pintarDona(p) {
    const vacio = !p.por_cuenta.length;
    $('#dona-vacio').hidden = !vacio;
    $('#dona').closest('.dona-caja').hidden = vacio;
    if (vacio) return;

    const segs = [];
    const leyenda = [];
    for (const c of p.por_cuenta) {
      const cuenta = porClave.get(c.cuenta);
      const nombre = cuenta ? cuenta.nombre : c.cuenta;
      const color = /^#[0-9a-f]{3,8}$/i.test(cuenta?.color || '') ? cuenta.color : '#94a3b8';
      const pct = Math.round((c.total_centavos / p.total_centavos) * 100);
      const texto = `${nombre}: ${P.dinero(c.total_centavos)} · ${pct}% · ${plural(c.dias, 'día', 'días')}`;
      segs.push({ nombre, valor: c.total_centavos, color, detalle: ['Días con inversión', String(c.dias)] });
      const marca = el('i');
      marca.style.setProperty('--c', color);
      leyenda.push(el('li', {}, el('a', { href: enlaceRecibos(p.mes, { cuenta: c.cuenta }), 'data-tip': texto },
        marca, el('strong', { text: nombre }),
        el('small', {}, el('b', { text: P.dinero(c.total_centavos) }), ` · ${pct}% · ${plural(c.dias, 'día', 'días')}`))));
    }
    const dona = $('#dona');
    if (!dona.querySelector('.dona-lienzo')) {
      dona.replaceChildren(el('div', { class: 'dona-lienzo' }), el('div', { class: 'dona-centro' }, el('strong'), el('span')));
    }
    const centro = dona.querySelector('.dona-centro');
    // Al pasar por un segmento el centro muestra esa cuenta; al salir, el total.
    const centrar = (s) => {
      centro.classList.toggle('elegido', Boolean(s));
      centro.firstChild.textContent = s ? P.dinero(s.valor) : compacto(p.total_centavos);
      centro.lastChild.textContent = s ? `${s.nombre} · ${Math.round((s.valor / p.total_centavos) * 100)}%`
        : plural(p.por_cuenta.length, 'cuenta', 'cuentas');
    };
    centrar(null);
    window.GraficosInicio?.dona(dona.querySelector('.dona-lienzo'), segs, p.total_centavos, centrar);
    $('#dona-leyenda').replaceChildren(...leyenda);
  }

  // ---------- anillo de conciliación (ECharts) ----------
  function pintarConciliacion(p) {
    const c = p.conciliacion;
    $('#c-ok').textContent = P.dinero(c.conciliado_centavos);
    $('#c-pen').textContent = P.dinero(c.pendiente_centavos);
    $('#c-ok-n').textContent = plural(c.conciliado_recibos, 'recibo', 'recibos');
    $('#c-pen-n').textContent = plural(c.pendiente_recibos, 'recibo', 'recibos');
    // Sobre lo pagado en recibos PDF del mes (no sobre la inversión de facturación).
    const base = c.conciliado_centavos + c.pendiente_centavos;
    const pct = base ? Math.round((c.conciliado_centavos / base) * 100) : 0;
    const anillo = $('#anillo');
    anillo.setAttribute('aria-valuenow', String(pct));
    anillo.dataset.tip = base
      ? `${pct}% conciliado · ${P.dinero(c.conciliado_centavos)} de ${P.dinero(base)}` : 'Sin recibos en este mes';
    window.GraficosInicio?.anillo(anillo, pct, Boolean(base));
  }

  function pintarUltimoDia(p) {
    const u = p.ultimo_dia;
    $('#ud-fecha').textContent = u ? P.fechaLarga(u.fecha) : 'Sin registros en este mes';
    $('#ud-total').textContent = u ? P.dinero(u.total_centavos) : '—';
    $('#ud-recibos').textContent = u ? u.ventas.toLocaleString('en-US') : '—';
    $('#ud-cuentas').textContent = u ? u.cuentas : '—';
  }

  function pintarRevision(p) {
    const items = [];
    const alerta = (texto, enlace) => items.push(el('li', { class: 'alerta' }, icono('i-alert'),
      el('span', {}, el('span', { text: texto }), enlace ? ' · ' : null,
        enlace ? el('a', { href: enlace[0], text: enlace[1] }) : null)));
    const c = p.conciliacion;
    const esActual = p.mes === p.hoy.slice(0, 7);

    if (!p.total_centavos) {
      alerta(esActual ? 'Aún no hay inversión registrada este mes' : 'No hay inversión registrada en este mes',
        yo.rol === 'admin' ? [`facturacion.html?mes=${p.mes}`, 'Registrar'] : null);
    }
    if (!p.recibos) {
      alerta(esActual ? 'Aún no hay recibos de Google Ads este mes' : 'No hay recibos de Google Ads en este mes', ['recibos.html?subir=1', 'Subir recibos']);
    }
    if (c.pendiente_recibos) {
      alerta(`${plural(c.pendiente_recibos, 'recibo', 'recibos')} sin conciliar (${P.dinero(c.pendiente_centavos)})`, [enlaceRecibos(p.mes), 'Revisar']);
    }
    if (p.revision.sin_billing) alerta(`${plural(p.revision.sin_billing, 'recibo', 'recibos')} sin Billing ID`, [enlaceRecibos(p.mes), 'Ver']);
    if (p.revision.sin_metodo) alerta(`${plural(p.revision.sin_metodo, 'recibo', 'recibos')} sin método de pago`, [enlaceRecibos(p.mes), 'Ver']);
    if (esActual && p.ultimo_pago) {
      const dias = Math.round((Date.parse(p.hoy) - Date.parse(p.ultimo_pago)) / 86400000);
      if (dias >= 7) alerta(`Último día registrado hace ${dias} días`);
    }
    if (!items.length) {
      items.push(el('li', { class: 'bien' }, icono('i-check'), el('span', { text: 'Todo en orden: datos completos y conciliados.' })));
    }
    $('#revision').replaceChildren(...items);
  }

  // ---------- carga ----------
  async function cargar(mes) {
    try {
      const p = await P.api(`api/recibos-google/panel${mes ? `?mes=${encodeURIComponent(mes)}` : ''}`);
      ultimoPanel = p;
      pintarMeses(p);
      pintarKpis(p);
      pintarArea(p);
      pintarDona(p);
      pintarConciliacion(p);
      pintarUltimoDia(p);
      pintarRevision(p);
      $('#pie-actualizado').textContent = p.actualizado ? `Última actualización: ${P.fechaHora(p.actualizado)}` : '';
      const url = new URL(window.location.href);
      if (mes) url.searchParams.set('mes', p.mes); else url.searchParams.delete('mes');
      window.history.replaceState(null, '', url);
    } catch (e) {
      if (e.status !== 401) P.avisar(`No se pudo cargar el resumen: ${e.message}`);
    }
  }

  async function iniciar() {
    let cuentas;
    try {
      yo = await P.iniciarPagina();
      cuentas = await P.api('api/recibos-google/cuentas');
    } catch (_) { return; }
    porClave = new Map(cuentas.map((c) => [c.clave, c]));
    document.title = `Inicio · ${yo.empresa}`;
    $('#pie-empresa').textContent = `Portal de pagos · ${yo.empresa}`;
    iniciarTooltip();
    $('#mes').addEventListener('change', (e) => cargar(e.target.value));
    // El área se redibuja al cambiar el ancho (girar el móvil, abrir la consola…).
    let tam = '';
    new ResizeObserver(([e]) => {
      const t = String(Math.round(e.contentRect.width));
      if (t !== tam && ultimoPanel) { tam = t; pintarArea(ultimoPanel); }
    }).observe($('#area'));
    const mes = new URLSearchParams(window.location.search).get('mes');
    await cargar(/^\d{4}-\d{2}$/.test(mes || '') ? mes : null);
  }

  iniciar();
})();
