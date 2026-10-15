(() => {
  'use strict';
  const P = window.Portal;
  const { $, el, icono } = P;
  const SVG = 'http://www.w3.org/2000/svg';
  const MESES_CORTOS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const COLOR_MES = '#4338ca';
  const COLOR_ANTERIOR = '#a3abbb';

  let yo = null;
  let porClave = new Map();
  let ultimoPanel = null;

  // ---------- utilidades ----------
  const diaCorto = (iso) => `${Number(iso.slice(8, 10))} ${MESES_CORTOS[Number(iso.slice(5, 7)) - 1]}`;
  const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;
  const diasDelMes = (mes) => { const [a, m] = mes.split('-').map(Number); return new Date(Date.UTC(a, m, 0)).getUTCDate(); };
  const finDeMes = (mes) => `${mes}-${String(diasDelMes(mes)).padStart(2, '0')}`;
  const enlaceRecibos = (mes, extra = {}) =>
    `recibos.html?${new URLSearchParams({ desde: `${mes}-01`, hasta: finDeMes(mes), ...extra })}`;
  const compacto = (c) => {
    const d = c / 100;
    return d >= 1000 ? `$${(d / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })}K` : `$${Math.round(d)}`;
  };
  function svg(tag, attrs = {}) {
    const n = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  }
  /** Máximo "redondo" del eje y su paso, para 4 divisiones. */
  function ejeRedondo(maximo) {
    if (maximo <= 0) return { tope: 10000, paso: 2500 };
    const bruto = maximo / 4;
    const potencia = 10 ** Math.floor(Math.log10(bruto));
    const paso = [1, 2, 2.5, 5, 10].map((f) => f * potencia).find((s) => s >= bruto);
    return { tope: paso * 4, paso };
  }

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
      if (e.target.closest?.('#area, .lienzo-3d')) return; // gestionan su propio tooltip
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
    $('#v-recibos').textContent = p.recibos.toLocaleString('es');
    $('#v-promedio').textContent = p.recibos ? P.dinero(p.promedio_centavos) : '—';
    $('#v-dias').textContent = p.dias_con_pagos;
    $('#v-recibos-nota').textContent = p.recibos
      ? `${plural(p.conciliacion.conciliado_recibos, 'conciliado', 'conciliados')} de ${p.recibos}` : 'Comprobantes PDF del mes';

    const nota = $('#v-delta');
    const ant = p.total_mes_anterior_centavos;
    if (ant > 0 && p.total_centavos > 0) {
      const pct = Math.round(((p.total_centavos - ant) / ant) * 100);
      nota.replaceChildren(
        el('span', { class: `delta ${pct > 0 ? 'sube' : pct < 0 ? 'baja' : ''}` },
          pct !== 0 ? icono('i-arrow') : null, el('span', { text: `${pct > 0 ? '+' : ''}${pct}%` })),
        el('span', { text: `vs. ${P.nombreMes(p.mes_anterior)}` }));
    } else {
      nota.textContent = 'Suma de los pagos del mes';
    }
    $('#v-dias-nota').textContent = p.mes === p.hoy.slice(0, 7)
      ? `De ${Number(p.hoy.slice(8, 10))} días transcurridos` : `De ${diasDelMes(p.mes)} días del mes`;
    for (const id of ['#kpi-inversion', '#kpi-recibos', '#kpi-promedio', '#kpi-dias']) $(id).href = enlaceRecibos(p.mes);

    $('#chip-datos').classList.toggle('sin-datos', !p.primer_pago);
    $('#chip-texto').textContent = p.primer_pago
      ? `Pagos registrados: ${diaCorto(p.primer_pago)} – ${diaCorto(p.ultimo_pago)}`
      : `Sin pagos en ${P.nombreMes(p.mes)}`;
  }

  // ---------- área: acumulado del mes vs. mes anterior ----------
  function acumulado(porDia, dias, hasta) {
    const mapa = new Map(porDia.map((d) => [Number(d.fecha.slice(8, 10)), d.total_centavos]));
    const serie = [];
    let suma = 0;
    for (let d = 1; d <= Math.min(dias, hasta); d += 1) { suma += mapa.get(d) || 0; serie.push(suma); }
    return { serie, mapa };
  }

  function pintarArea(p) {
    const caja = $('#area');
    const ancho = caja.clientWidth;
    const alto = caja.clientHeight;
    if (!ancho) return;
    const esActual = p.mes === p.hoy.slice(0, 7);
    const D = diasDelMes(p.mes);
    const Dant = diasDelMes(p.mes_anterior);
    const actual = acumulado(p.por_dia, D, esActual ? Number(p.hoy.slice(8, 10)) : D);
    const anterior = acumulado(p.por_dia_anterior, Dant, Dant);
    const X = Math.max(D, Dant);
    const { tope, paso } = ejeRedondo(Math.max(0, ...actual.serie, ...anterior.serie));
    const m = { izq: 50, der: 14, arr: 10, aba: 26 };
    const w = ancho - m.izq - m.der;
    const h = alto - m.arr - m.aba;
    const x = (d) => m.izq + ((d - 1) / (X - 1)) * w;
    const y = (v) => m.arr + h - (v / tope) * h;

    const raiz = svg('svg', { viewBox: `0 0 ${ancho} ${alto}`, 'aria-hidden': 'true' });
    const defs = svg('defs');
    const grad = svg('linearGradient', { id: 'grad-area', x1: '0', y1: '0', x2: '0', y2: '1' });
    grad.append(svg('stop', { offset: '0', 'stop-color': COLOR_MES, 'stop-opacity': '.22' }),
      svg('stop', { offset: '1', 'stop-color': COLOR_MES, 'stop-opacity': '0' }));
    defs.append(grad);
    raiz.append(defs);

    for (let v = 0; v <= tope; v += paso) {
      raiz.append(svg('line', { class: v === 0 ? 'base' : 'rejilla', x1: m.izq, x2: ancho - m.der, y1: y(v), y2: y(v) }));
      const t = svg('text', { x: m.izq - 8, y: y(v) + 4, 'text-anchor': 'end' });
      t.textContent = compacto(v);
      raiz.append(t);
    }
    for (let d = 1; d <= X; d += 1) {
      if (d !== 1 && d !== X && d % 5) continue;
      if (X - d < 3 && d !== X) continue;
      const t = svg('text', { x: x(d), y: alto - 6, 'text-anchor': 'middle' });
      t.textContent = String(d);
      raiz.append(t);
    }

    const linea = (serie) => serie.map((v, i) => `${i ? 'L' : 'M'}${x(i + 1).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
    if (anterior.serie.length > 1) {
      raiz.append(svg('path', { d: linea(anterior.serie), stroke: COLOR_ANTERIOR, 'stroke-width': 2, fill: 'none', 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    }
    if (actual.serie.length) {
      const n = actual.serie.length;
      raiz.append(svg('path', { d: `${linea(actual.serie)} L${x(n).toFixed(1)} ${y(0)} L${x(1)} ${y(0)} Z`, fill: 'url(#grad-area)' }));
      raiz.append(svg('path', { d: linea(actual.serie), stroke: COLOR_MES, 'stroke-width': 2.5, fill: 'none', 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
      for (const [d] of actual.mapa) {
        if (d > n) continue;
        raiz.append(svg('circle', { cx: x(d), cy: y(actual.serie[d - 1]), r: 4, fill: COLOR_MES, stroke: '#fff', 'stroke-width': 2 }));
      }
      // Etiqueta directa al final de la serie del mes.
      const fin = svg('text', { x: Math.min(x(n) + 8, ancho - m.der - 60), y: y(actual.serie[n - 1]) - 10, 'font-weight': 700 });
      fin.style.fill = '#1e1b4b';
      fin.textContent = compacto(actual.serie[n - 1]);
      raiz.append(fin);
    }

    // Capa de hover: línea vertical + tooltip con el día, el pago y los acumulados.
    const cruz = svg('line', { class: 'cruz', y1: m.arr, y2: m.arr + h, visibility: 'hidden' });
    const punto = svg('circle', { r: 6, fill: COLOR_MES, stroke: '#fff', 'stroke-width': 2.5, visibility: 'hidden' });
    const capa = svg('rect', { x: m.izq, y: m.arr, width: w, height: h, fill: 'transparent' });
    raiz.append(cruz, punto, capa);
    capa.addEventListener('pointermove', (e) => {
      const r = raiz.getBoundingClientRect();
      const d = Math.max(1, Math.min(X, Math.round(((e.clientX - r.left - m.izq) / w) * (X - 1)) + 1));
      cruz.setAttribute('x1', x(d)); cruz.setAttribute('x2', x(d)); cruz.setAttribute('visibility', 'visible');
      const fecha = `${p.mes}-${String(d).padStart(2, '0')}`;
      const partes = [diaCorto(fecha)];
      if (d <= actual.serie.length) {
        punto.setAttribute('cx', x(d)); punto.setAttribute('cy', y(actual.serie[d - 1])); punto.setAttribute('visibility', 'visible');
        partes.push(`Pagado ese día: ${P.dinero(actual.mapa.get(d) || 0)}`, `Acumulado: ${P.dinero(actual.serie[d - 1])}`);
      } else {
        punto.setAttribute('visibility', 'hidden');
        if (d <= D) partes.push('Todavía no llega');
      }
      if (d <= anterior.serie.length) partes.push(`${P.nombreMes(p.mes_anterior)}: ${P.dinero(anterior.serie[d - 1])}`);
      mostrarTip(partes.join(' · '), e.clientX, e.clientY);
    });
    capa.addEventListener('pointerleave', () => {
      cruz.setAttribute('visibility', 'hidden'); punto.setAttribute('visibility', 'hidden'); ocultarTip();
    });

    caja.replaceChildren(raiz);
    caja.setAttribute('aria-label', actual.serie.length
      ? `Acumulado de ${P.nombreMes(p.mes)}: ${P.dinero(actual.serie[actual.serie.length - 1])}; ${P.nombreMes(p.mes_anterior)} cerró en ${P.dinero(anterior.serie[anterior.serie.length - 1] || 0)}`
      : 'Sin pagos en este mes');

    const clave = (color, texto) => el('span', {}, (() => { const i = el('i'); i.style.setProperty('--s', color); return i; })(), texto);
    $('#leyenda-area').replaceChildren(
      clave(COLOR_MES, `${P.nombreMes(p.mes)} (este mes)`),
      clave(COLOR_ANTERIOR, `${P.nombreMes(p.mes_anterior)} (mes anterior)`));
  }

  // ---------- 3D (el módulo se pide al arrancar, en paralelo con la API) ----------
  let modulo3d = null;
  let cargando3d = null;
  let dona3d = null;
  let anillo3d = null;
  let segmentosDona = [];
  const cargar3D = () => {
    cargando3d ||= import('./graficos3d.js').then((m) => { modulo3d = m; return m; }).catch(() => null);
    return cargando3d;
  };

  function centroDona(p, seg) {
    const centro = $('#dona .dona-centro');
    if (!centro) return;
    const [fuerte, sub] = centro.children;
    if (seg) {
      fuerte.textContent = P.dinero(seg.valor);
      sub.textContent = `${seg.nombre} · ${Math.round((seg.valor / p.total_centavos) * 100)}%`;
    } else {
      fuerte.textContent = compacto(p.total_centavos);
      sub.textContent = plural(p.por_cuenta.length, 'cuenta', 'cuentas');
    }
    centro.classList.toggle('elegido', Boolean(seg));
  }

  function pintar3D(p) {
    if (!modulo3d) return;
    dona3d?.destruir(); dona3d = null;
    anillo3d?.destruir(); anillo3d = null;
    const dona = $('#dona');
    if (segmentosDona.length) {
      dona3d = modulo3d.crearDona(dona, segmentosDona, {
        alSeleccionar: (seg) => centroDona(p, seg),
        alPasar: (seg, x, y) => (seg ? mostrarTip(seg.texto, x, y) : ocultarTip()),
      });
    }
    dona.classList.toggle('con-3d', Boolean(dona3d));
    $('#dona-pista').hidden = !dona3d;
    const anillo = $('#anillo');
    anillo3d = modulo3d.crearAnillo(anillo, Number(anillo.getAttribute('aria-valuenow')) || 0);
    anillo.classList.toggle('con-3d', Boolean(anillo3d));
  }

  // Las gráficas nacen con .con-3d (sin 2D a la vista); solo vuelven al 2D si no hay 3D.
  function sin3D() {
    $('#dona').classList.remove('con-3d');
    $('#anillo').classList.remove('con-3d');
  }

  // ---------- dona por cuenta ----------
  function pintarDona(p) {
    segmentosDona = [];
    const vacio = !p.por_cuenta.length;
    $('#dona-vacio').hidden = !vacio;
    $('#dona').closest('.dona-caja').hidden = vacio;
    if (vacio) return;

    const R = 80;
    const C = 2 * Math.PI * R;
    const hueco = p.por_cuenta.length > 1 ? 3 : 0; // separación entre segmentos
    const raiz = svg('svg', { viewBox: '0 0 190 190' });
    raiz.append(svg('circle', { cx: 95, cy: 95, r: R, fill: 'none', stroke: '#f0f1f5', 'stroke-width': 26 }));
    let desplazado = 0;
    const leyenda = [];
    for (const c of p.por_cuenta) {
      const cuenta = porClave.get(c.cuenta);
      const nombre = cuenta ? cuenta.nombre : c.cuenta;
      const color = /^#[0-9a-f]{3,8}$/i.test(cuenta?.color || '') ? cuenta.color : '#94a3b8';
      const frac = c.total_centavos / p.total_centavos;
      const largo = Math.max(1, frac * C - hueco);
      const pct = Math.round(frac * 100);
      const texto = `${nombre}: ${P.dinero(c.total_centavos)} · ${pct}% · ${plural(c.recibos, 'recibo', 'recibos')}`;
      raiz.append(svg('circle', {
        cx: 95, cy: 95, r: R, fill: 'none', stroke: color, 'stroke-width': 26,
        'stroke-dasharray': `${largo} ${C - largo}`, 'stroke-dashoffset': -desplazado, 'data-tip': texto,
      }));
      desplazado += frac * C;
      segmentosDona.push({ nombre, valor: c.total_centavos, color, texto });
      const marca = el('i');
      marca.style.setProperty('--c', color);
      leyenda.push(el('li', {}, el('a', { href: enlaceRecibos(p.mes, { cuenta: c.cuenta }), 'data-tip': texto },
        marca, el('strong', { text: nombre }),
        el('small', {}, el('b', { text: P.dinero(c.total_centavos) }), ` · ${pct}% · ${plural(c.recibos, 'recibo', 'recibos')}`))));
    }
    $('#dona').replaceChildren(raiz, el('div', { class: 'dona-centro' },
      el('strong', { text: compacto(p.total_centavos) }), el('span', { text: `${plural(p.por_cuenta.length, 'cuenta', 'cuentas')}` })));
    $('#dona-leyenda').replaceChildren(...leyenda);
  }

  // ---------- anillo de conciliación ----------
  function pintarConciliacion(p) {
    const c = p.conciliacion;
    $('#c-ok').textContent = P.dinero(c.conciliado_centavos);
    $('#c-pen').textContent = P.dinero(c.pendiente_centavos);
    $('#c-ok-n').textContent = plural(c.conciliado_recibos, 'recibo', 'recibos');
    $('#c-pen-n').textContent = plural(c.pendiente_recibos, 'recibo', 'recibos');
    const pct = p.total_centavos ? Math.round((c.conciliado_centavos / p.total_centavos) * 100) : 0;
    const R = 62;
    const C = 2 * Math.PI * R;
    const raiz = svg('svg', { viewBox: '0 0 150 150' });
    raiz.append(svg('circle', { cx: 75, cy: 75, r: R, fill: 'none', stroke: '#e7f6ec', 'stroke-width': 14 }));
    if (pct > 0) {
      raiz.append(svg('circle', { cx: 75, cy: 75, r: R, fill: 'none', stroke: '#15803d', 'stroke-width': 14,
        'stroke-linecap': 'round', 'stroke-dasharray': `${(pct / 100) * C} ${C}` }));
    }
    const anillo = $('#anillo');
    anillo.setAttribute('aria-valuenow', String(pct));
    anillo.dataset.tip = p.total_centavos
      ? `${pct}% conciliado · ${P.dinero(c.conciliado_centavos)} de ${P.dinero(p.total_centavos)}` : 'Sin pagos en este mes';
    anillo.replaceChildren(raiz, el('div', { class: 'anillo-centro' },
      el('strong', { text: p.total_centavos ? `${pct}%` : '—' }), el('span', { text: 'conciliado' })));
  }

  function pintarUltimoDia(p) {
    const u = p.ultimo_dia;
    $('#ud-fecha').textContent = u ? P.fechaLarga(u.fecha) : 'Sin pagos en este mes';
    $('#ud-total').textContent = u ? P.dinero(u.total_centavos) : '—';
    $('#ud-recibos').textContent = u ? u.recibos : '—';
    $('#ud-cuentas').textContent = u ? u.cuentas : '—';
  }

  function pintarRevision(p) {
    const items = [];
    const alerta = (texto, enlace) => items.push(el('li', { class: 'alerta' }, icono('i-alert'),
      el('span', {}, el('span', { text: texto }), enlace ? ' · ' : null,
        enlace ? el('a', { href: enlace[0], text: enlace[1] }) : null)));
    const c = p.conciliacion;
    const esActual = p.mes === p.hoy.slice(0, 7);

    if (!p.recibos) {
      alerta(esActual ? 'Aún no hay pagos registrados este mes' : 'No hay pagos registrados en este mes', ['recibos.html?subir=1', 'Subir recibos']);
    }
    if (c.pendiente_recibos) {
      alerta(`${plural(c.pendiente_recibos, 'recibo', 'recibos')} sin conciliar (${P.dinero(c.pendiente_centavos)})`, [enlaceRecibos(p.mes), 'Revisar']);
    }
    if (p.revision.sin_billing) alerta(`${plural(p.revision.sin_billing, 'recibo', 'recibos')} sin Billing ID`, [enlaceRecibos(p.mes), 'Ver']);
    if (p.revision.sin_metodo) alerta(`${plural(p.revision.sin_metodo, 'recibo', 'recibos')} sin método de pago`, [enlaceRecibos(p.mes), 'Ver']);
    if (esActual && p.ultimo_pago) {
      const dias = Math.round((Date.parse(p.hoy) - Date.parse(p.ultimo_pago)) / 86400000);
      if (dias >= 7) alerta(`Último pago registrado hace ${dias} días`);
    }
    if (!items.length) {
      items.push(el('li', { class: 'bien' }, icono('i-check'), el('span', { text: 'Todo en orden: datos completos y conciliados.' })));
    }
    $('#revision').replaceChildren(...items);
  }

  function pintarAccesos(p) {
    const acceso = (href, color, ico, titulo, sub) =>
      el('a', { class: `acceso ${color}`, href }, el('span', { class: 'acceso-icono' }, icono(ico)),
        el('span', {}, el('strong', { text: titulo }), el('small', { text: sub })), icono('i-arrow'));
    const lista = [
      acceso('recibos.html?subir=1', 'indigo', 'i-plus', 'Subir recibos', 'Arrastra o elige los PDF'),
      acceso(enlaceRecibos(p.mes), 'esmeralda', 'i-doc', 'Ver recibos', `Historial de ${P.nombreMes(p.mes)}`),
      acceso(`api/recibos-google/exportar?${new URLSearchParams({ desde: `${p.mes}-01`, hasta: finDeMes(p.mes) })}`,
        'ambar', 'i-export', 'Exportar el mes', 'CSV listo para Excel'),
      yo.rol === 'admin'
        ? acceso('usuarios.html', 'rosa', 'i-users', 'Usuarios', 'Altas, roles y contraseñas')
        : acceso('recibos.html', 'rosa', 'i-search', 'Buscar Billing ID', 'Con o sin guiones'),
    ];
    $('#accesos').replaceChildren(...lista);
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
      pintarAccesos(p);
      pintar3D(p);
      $('#pie-actualizado').textContent = p.actualizado ? `Última actualización: ${P.fechaHora(p.actualizado)}` : '';
      const url = new URL(window.location.href);
      if (mes) url.searchParams.set('mes', p.mes); else url.searchParams.delete('mes');
      window.history.replaceState(null, '', url);
    } catch (e) {
      if (e.status !== 401) P.avisar(`No se pudo cargar el resumen: ${e.message}`);
    }
  }

  async function iniciar() {
    cargar3D();
    let cuentas;
    try {
      yo = await P.iniciarPagina();
      cuentas = await P.api('api/recibos-google/cuentas');
    } catch (_) { return; }
    porClave = new Map(cuentas.map((c) => [c.clave, c]));
    document.title = `Inicio · ${yo.empresa}`;
    const fechaHoy = new Date(`${P.hoy}T12:00:00Z`).toLocaleDateString('es', {
      weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
    $('#saludo').textContent = `Hola, ${yo.nombre.split(' ')[0]} · ${fechaHoy}`;
    $('#pie-empresa').textContent = `Portal de pagos · ${yo.empresa}`;
    iniciarTooltip();
    $('#mes').addEventListener('change', (e) => cargar(e.target.value));
    // El área se redibuja al cambiar el ancho (girar el móvil, abrir la consola…).
    let tam = '';
    new ResizeObserver(([e]) => {
      const t = `${Math.round(e.contentRect.width)}x${Math.round(e.contentRect.height)}`;
      if (t !== tam && ultimoPanel) { tam = t; pintarArea(ultimoPanel); }
    }).observe($('#area'));
    const mes = new URLSearchParams(window.location.search).get('mes');
    await cargar(/^\d{4}-\d{2}$/.test(mes || '') ? mes : null);
    cargar3D().then((m) => {
      if (!m) sin3D();
      else if (ultimoPanel) pintar3D(ultimoPanel);
    });
  }

  iniciar();
})();
