/* Facturación: tabla diaria editable (monto y ventas por cuenta, y puntos del día).
   Todo se calcula en centavos (y los puntos en centésimas) para no arrastrar errores de float.
   Se guarda solo al salir de una celda (o al pegar): el mes entero en un PUT; `base` evita pisar
   lo que otro guardó mientras tanto. */
(() => {
  'use strict';
  const P = window.Portal;
  const { $, el } = P;
  const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
  const NUM_RE = /^\d{1,9}(?:\.\d{1,2})?$/;

  let cuentas = [];
  let anterior = { mes: '', monto_centavos: 0, ventas: 0, puntos: '0' };
  let gastoGoogle = null; // gasto del mes según el informe de Google Ads (PDF), por cuenta
  let mesActual = '';
  let base = null;
  let sucio = false;
  let guardando = false;
  let otraVez = false;

  // ---------- números ----------
  /** Normaliza lo escrito a '1234.5'. La coma es de miles si va seguida de 3 cifras
      ('1,500' → 1500) y decimal si va seguida de 1 o 2 ('12,5' → 12.5). Si no, queda inválido. */
  function limpio(s) {
    const t = String(s ?? '').replace(/[$\s]/g, '');
    if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(t)) return t.replace(/,/g, '');
    if (/^\d+,\d{1,2}$/.test(t)) return t.replace(',', '.');
    return t;
  }
  /** '1,234.5' → 123450. '' → null. Inválido → NaN. */
  function aCent(texto) {
    const s = limpio(texto);
    if (s === '') return null;
    if (!NUM_RE.test(s)) return NaN;
    const [ent, dec = ''] = s.split('.');
    return Number(ent) * 100 + Number(dec.padEnd(2, '0'));
  }
  function aEntero(texto) {
    const s = limpio(texto);
    if (s === '') return null;
    return /^\d{1,7}$/.test(s) ? Number(s) : NaN;
  }
  const centATexto = (c) => `${Math.floor(c / 100)}.${String(c % 100).padStart(2, '0')}`;
  const miles = (c) => (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const puntosTexto = (c) => (c / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });
  const entero = (n) => n.toLocaleString('en-US');

  // Ventas por cuenta y total de ventas del día son enteros; montos y puntos llevan decimales.
  const esEntero = (campo) => campo === 'ventas' || campo === 'vtotal';

  /** Lo que muestra una celda sin foco. */
  function formatear(input) {
    const tipo = input.dataset.campo;
    const v = esEntero(tipo) ? aEntero(input.value) : aCent(input.value);
    input.setAttribute('aria-invalid', String(Number.isNaN(v)));
    if (v == null || Number.isNaN(v)) return;
    input.value = esEntero(tipo) ? entero(v) : tipo === 'puntos' ? puntosTexto(v) : miles(v);
  }
  const valor = (input) => (esEntero(input.dataset.campo) ? aEntero(input.value) : aCent(input.value));
  const num = (input) => { const v = valor(input); return Number.isNaN(v) || v == null ? 0 : v; };

  // ---------- tabla ----------
  function diasDelMes(mes) {
    const [a, m] = mes.split('-').map(Number);
    const n = new Date(Date.UTC(a, m, 0)).getUTCDate();
    return Array.from({ length: n }, (_, i) => `${mes}-${String(i + 1).padStart(2, '0')}`);
  }

  function celdaInput(campo, etiqueta, extra = {}) {
    return el('td', { class: 'fac-in', 'data-c': extra['data-cuenta'] || null }, el('input', {
      type: 'text', inputmode: esEntero(campo) ? 'numeric' : 'decimal', autocomplete: 'off',
      'data-campo': campo, 'aria-label': etiqueta, spellcheck: 'false', ...extra,
    }));
  }
  const celdaCalc = (clase, cuenta) => el('td', { class: `fac-calc ${clase || ''}`, 'data-c': cuenta || null });

  function pintarCabecera() {
    const grupos = el('tr', {},
      el('th', { class: 'fac-fecha', rowspan: '2', scope: 'col', text: 'Fecha' }),
      ...cuentas.map((c) => P.colorCuenta(el('th', { class: 'fac-grupo', colspan: '3', scope: 'colgroup', 'data-c': c.clave },
        el('span', { text: c.nombre })), c.color)),
      el('th', { class: 'fac-grupo fac-grupo-total', colspan: '5', scope: 'colgroup', text: 'Totales' }));
    const sub = (texto, clase, cuenta) => el('th', { scope: 'col', class: clase || '', text: texto, 'data-c': cuenta || null });
    const columnas = el('tr', {},
      ...cuentas.flatMap((c) => [sub('Monto', '', c.clave), sub('Ventas por día', '', c.clave), sub('Valor de venta', 'fac-sep', c.clave)]),
      sub('Total del día', 'fac-t'), sub('Total ventas', 'fac-t'), sub('Valor venta', 'fac-t'),
      sub('Total puntos', 'fac-t'), sub('CPA puntos', 'fac-t'));
    $('#thead').replaceChildren(grupos, columnas);
  }

  function pintarCuerpo(datos) {
    const hoy = datos.hoy;
    const filas = diasDelMes(datos.mes).map((fecha) => {
      const d = new Date(`${fecha}T12:00:00Z`);
      const dia = d.getUTCDay();
      const corta = `${d.getUTCDate()} ${P.nombreMes(fecha).slice(0, 3)}`;
      const guardado = datos.dias[fecha] || { cuentas: {}, puntos: null };
      const tr = el('tr', {
        'data-fecha': fecha,
        class: [dia === 0 || dia === 6 ? 'finde' : '', fecha === hoy ? 'hoy' : '', fecha > hoy ? 'futuro' : '']
          .filter(Boolean).join(' ') || null,
      }, el('th', { class: 'fac-fecha', scope: 'row' },
        el('span', { class: 'fac-dia', text: DIAS[dia] }), el('span', { text: String(d.getUTCDate()).padStart(2, '0') })));
      for (const c of cuentas) {
        const g = guardado.cuentas[c.clave] || {};
        const m = celdaInput('monto', `Monto ${c.nombre}, ${corta}`, { 'data-cuenta': c.clave });
        const v = celdaInput('ventas', `Ventas ${c.nombre}, ${corta}`, { 'data-cuenta': c.clave });
        if (g.monto_centavos != null) m.firstChild.value = centATexto(g.monto_centavos);
        if (g.ventas != null) v.firstChild.value = String(g.ventas);
        tr.append(m, v, celdaCalc('fac-sep', c.clave));
      }
      // Total de ventas del día: si se anota, manda; si se deja vacío, es la suma de las cuentas
      // (se ve como texto de ayuda dentro de la celda).
      const vt = celdaInput('vtotal', `Total ventas, ${corta}`);
      vt.classList.add('fac-t');
      if (guardado.ventas != null) vt.firstChild.value = String(guardado.ventas);
      const pt = celdaInput('puntos', `Puntos, ${corta}`);
      if (guardado.puntos != null) pt.firstChild.value = guardado.puntos;
      tr.append(celdaCalc('fac-t'), vt, celdaCalc('fac-t'), pt, celdaCalc('fac-t'));
      tr.querySelectorAll('input').forEach(formatear);
      return tr;
    });
    $('#tbody').replaceChildren(...filas);
    // Índice de columna editable: Enter/flechas y el pegado lo usan para moverse.
    filas.forEach((tr) => tr.querySelectorAll('input').forEach((inp, i) => { inp.dataset.col = String(i); }));
    filas.forEach(recalcularFila);

    const pie = el('tr', {}, el('th', { class: 'fac-fecha', scope: 'row', text: 'Totales' }),
      ...cuentas.flatMap((c) => [celdaCalc('', c.clave), celdaCalc('', c.clave), celdaCalc('fac-sep', c.clave)]),
      celdaCalc('fac-t'), celdaCalc('fac-t'), celdaCalc('fac-t'), celdaCalc('fac-t'), celdaCalc('fac-t'));
    $('#tfoot').replaceChildren(pie);
    recalcularTotales();
  }

  const dinero = (c) => P.dinero(Math.round(c));
  const division = (centavos, entre) => (entre > 0 ? dinero(centavos / entre) : '');

  /** Valores de una fila: [{monto, ventas} por cuenta], total de ventas anotado (o null) y
      puntos (centésimas). */
  function leerFila(tr) {
    const por = cuentas.map((c) => ({
      monto: num(tr.querySelector(`input[data-cuenta="${c.clave}"][data-campo="monto"]`)),
      ventas: num(tr.querySelector(`input[data-cuenta="${c.clave}"][data-campo="ventas"]`)),
    }));
    const vt = valor(tr.querySelector('input[data-campo="vtotal"]'));
    return { fecha: tr.dataset.fecha, por, vtotal: vt == null || Number.isNaN(vt) ? null : vt,
      puntos: num(tr.querySelector('input[data-campo="puntos"]')) };
  }
  /** Ventas del día: el total anotado o, si no hay, la suma de las cuentas. */
  const ventasDeFila = (f) => f.vtotal ?? f.por.reduce((s, p) => s + p.ventas, 0);

  /** Escribe las celdas calculadas de una fila (o del pie). En la fila, el total de ventas es una
      celda editable y no se escribe aquí. */
  function escribirCalculos(celdas, por, puntos, esPie, ventas) {
    let i = 0;
    let total = 0;
    for (const p of por) {
      if (esPie) {
        celdas[i].textContent = p.monto ? dinero(p.monto) : '—';
        celdas[i + 1].textContent = p.ventas ? entero(p.ventas) : '—';
        i += 2;
      }
      celdas[i].textContent = division(p.monto, p.ventas);
      i += 1;
      total += p.monto;
    }
    celdas[i++].textContent = total ? dinero(total) : '';
    if (esPie) celdas[i++].textContent = ventas ? entero(ventas) : '';
    celdas[i++].textContent = division(total, ventas);
    if (esPie) celdas[i++].textContent = puntos ? puntosTexto(puntos) : '';
    // CPA = total del día ÷ puntos (puntos en centésimas).
    celdas[i].textContent = puntos > 0 ? dinero((total * 100) / puntos) : '';
  }

  function recalcularFila(tr) {
    const f = leerFila(tr);
    const suma = f.por.reduce((s, p) => s + p.ventas, 0);
    tr.querySelector('input[data-campo="vtotal"]').placeholder = suma ? entero(suma) : '';
    tr.classList.toggle('con-datos', f.por.some((p) => p.monto || p.ventas) || f.vtotal != null || f.puntos > 0);
    escribirCalculos([...tr.querySelectorAll('.fac-calc')], f.por, f.puntos, false, ventasDeFila(f));
  }

  function recalcularTotales() {
    const filas = [...$('#tbody').rows].map(leerFila);
    const por = cuentas.map((_, i) => ({
      monto: filas.reduce((s, f) => s + f.por[i].monto, 0),
      ventas: filas.reduce((s, f) => s + f.por[i].ventas, 0),
    }));
    const puntos = filas.reduce((s, f) => s + f.puntos, 0);
    const ventas = filas.reduce((s, f) => s + ventasDeFila(f), 0);
    escribirCalculos([...$('#tfoot').querySelectorAll('.fac-calc')], por, puntos, true, ventas);
    pintarKpis(por, puntos, filas, ventas);
  }

  // ---------- indicadores del mes (se recalculan al editar) ----------
  const SVG = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs = {}) {
    const n = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  }

  /** Curva monótona (Fritsch–Carlson) por los puntos [[x, y], …]: suave y sin pasarse de los datos. */
  function curva(pts) {
    const n = pts.length;
    if (n < 2) return n ? `M${pts[0][0]} ${pts[0][1]}` : '';
    const s = [];
    for (let i = 0; i < n - 1; i++) s.push((pts[i + 1][1] - pts[i][1]) / (pts[i + 1][0] - pts[i][0]));
    const m = pts.map((_, i) => (i === 0 ? s[0] : i === n - 1 ? s[n - 2] : s[i - 1] * s[i] <= 0 ? 0 : (s[i - 1] + s[i]) / 2));
    for (let i = 0; i < n - 1; i++) {
      if (s[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
      const a = m[i] / s[i];
      const b = m[i + 1] / s[i];
      const h = a * a + b * b;
      if (h > 9) { const t = 3 / Math.sqrt(h); m[i] = t * a * s[i]; m[i + 1] = t * b * s[i]; }
    }
    let d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
    for (let i = 0; i < n - 1; i++) {
      const dx = (pts[i + 1][0] - pts[i][0]) / 3;
      d += ` C${(pts[i][0] + dx).toFixed(1)} ${(pts[i][1] + m[i] * dx).toFixed(1)} ${(pts[i + 1][0] - dx).toFixed(1)} ${(pts[i + 1][1] - m[i + 1] * dx).toFixed(1)} ${pts[i + 1][0].toFixed(1)} ${pts[i + 1][1].toFixed(1)}`;
    }
    return d;
  }

  /** Días que cuentan para las series: hasta hoy en el mes en curso, todos en los meses pasados. */
  let hoyMes = '';
  const diasSerie = (filas) => filas.filter((f) => f.fecha <= hoyMes);

  // Gráfico grande (ECharts, en vendor/): barras apiladas con lo de cada cuenta por día, curva del
  // acumulado del mes en el eje derecho, el mejor día marcado y la línea del promedio diario.
  // La CSP no deja estilos en línea: el globo se arma con nodos (el()) y el color va por CSSOM.
  let ultimaSerie = [];
  let grafico = null;
  let estrecho = false;
  const usd = (c) => P.dinero(Math.round(c));
  const corto = (dolares) => (dolares >= 1000 ? `$${(dolares / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })}K` : `$${Math.round(dolares)}`);
  const conAlfa = (color, a) => window.echarts.color.modifyAlpha(color, a);
  const degradado = (color) => new window.echarts.graphic.LinearGradient(0, 0, 0, 1,
    [{ offset: 0, color }, { offset: 1, color: conAlfa(color, 0.55) }]);

  function globo(params) {
    const i = params[0].dataIndex;
    const d = ultimaSerie.find((s) => s.dia === i + 1);
    const caja = el('div', { class: 'fac-tip' }, el('strong', { text: P.fechaLarga(`${mesActual}-${String(i + 1).padStart(2, '0')}`) }));
    if (!d) { caja.append(el('span', { class: 'fac-tip-nada', text: 'Sin registros' })); return caja; }
    cuentas.forEach((c, k) => {
      if (!d.por[k]) return;
      const punto = el('i');
      punto.style.background = c.color;
      caja.append(el('div', { class: 'fac-tip-fila' }, punto, el('span', { text: c.nombre }), el('b', { text: usd(d.por[k]) })));
    });
    caja.append(el('div', { class: 'fac-tip-fila fac-tip-total' }, el('span', { text: 'Total del día' }), el('b', { text: usd(d.total) })),
      el('div', { class: 'fac-tip-fila fac-tip-acum' }, el('span', { text: 'Acumulado del mes' }), el('b', { text: usd(d.acumulado) })));
    return caja;
  }

  // ECharts se pide solo cuando el gráfico está a la vista: en el móvil está oculto y no se descarga.
  let pidiendoECharts = null;
  const cargarECharts = () => {
    pidiendoECharts ||= new Promise((ok) => {
      const s = el('script', { src: 'vendor/echarts-5.5.1.min.js' });
      s.addEventListener('load', ok);
      s.addEventListener('error', ok);
      document.head.append(s);
    });
    return pidiendoECharts;
  };

  function pintarGrafico(serie = ultimaSerie) {
    ultimaSerie = serie;
    const caja = $('#fac-area');
    if (!mesActual || !caja.clientWidth) return;
    if (!window.echarts) { cargarECharts().then(() => window.echarts && pintarGrafico()); return; }
    if (!grafico) {
      grafico = window.echarts.init(caja, null, { renderer: 'canvas' });
      caja.append(el('p', { class: 'fac-area-vacia', id: 'fac-area-vacia', text: 'Aún no hay montos registrados en este mes.', hidden: true }));
    }
    $('#fac-area-vacia').hidden = serie.length > 0;
    const n = diasDelMes(mesActual).length;
    const dias = Array.from({ length: n }, (_, i) => i + 1);
    const porDia = new Map(serie.map((d) => [d.dia, d]));
    const mejor = serie.reduce((a, b) => (b.total > (a?.total ?? 0) ? b : a), null);
    const conDatos = serie.filter((d) => d.total > 0);
    const promedio = conDatos.length ? conDatos.reduce((s, d) => s + d.total, 0) / conDatos.length / 100 : 0;
    const mes = P.nombreMes(mesActual).slice(0, 3);
    const tipo = { fontFamily: 'Inter, system-ui, sans-serif', color: '#62707a', fontSize: 11 };
    estrecho = caja.clientWidth < 560;
    const cadaCuanto = estrecho ? 10 : 5;

    const barras = cuentas.map((c, k) => ({
      name: c.nombre, type: 'bar', stack: 'dia', barMaxWidth: 22, yAxisIndex: 0,
      itemStyle: { color: degradado(c.color), borderRadius: k === cuentas.length - 1 ? [5, 5, 0, 0] : 0 },
      emphasis: { focus: 'series', itemStyle: { shadowBlur: 12, shadowColor: conAlfa(c.color, 0.45) } },
      data: dias.map((dia) => { const d = porDia.get(dia); return d && d.por[k] ? d.por[k] / 100 : null; }),
      animationDelay: (i) => i * 18 + k * 60,
    }));
    if (barras.length && mejor && mejor.total > 0) {
      barras.at(-1).markPoint = {
        symbol: 'pin', symbolSize: 46, itemStyle: { color: '#003e55' },
        label: { formatter: () => corto(mejor.total / 100), fontFamily: 'Inter, sans-serif', fontSize: 10, fontWeight: 700 },
        data: [{ name: 'Mejor día', coord: [mejor.dia - 1, mejor.total / 100] }],
      };
      barras.at(-1).markLine = {
        silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#30a0c8', width: 1.5 },
        label: { position: 'insideEndTop', formatter: `Promedio ${corto(promedio)}`, color: '#005f82', fontFamily: 'Inter, sans-serif', fontSize: 11, fontWeight: 600 },
        data: [{ yAxis: promedio }],
      };
    }
    const acumulado = {
      name: 'Acumulado del mes', type: 'line', yAxisIndex: 1, smooth: 0.35, symbol: 'circle', symbolSize: 7, showSymbol: false,
      lineStyle: { width: 3, color: '#007098', shadowBlur: 10, shadowColor: 'rgba(0,112,152,.35)', shadowOffsetY: 6 },
      itemStyle: { color: '#007098', borderColor: '#fff', borderWidth: 2 },
      areaStyle: { color: new window.echarts.graphic.LinearGradient(0, 0, 0, 1,
        [{ offset: 0, color: 'rgba(48,160,200,.28)' }, { offset: 1, color: 'rgba(48,160,200,0)' }]) },
      endLabel: { show: serie.length > 0, formatter: ({ value }) => corto(value), color: '#003e55', fontFamily: 'Inter, sans-serif', fontWeight: 700, fontSize: 12,
        backgroundColor: '#fff', borderColor: 'rgba(0,112,152,.25)', borderWidth: 1, padding: [4, 8], borderRadius: 4 },
      data: dias.map((dia) => { const d = porDia.get(dia); return d ? d.acumulado / 100 : null; }),
      z: 3, animationDuration: 1400,
    };

    grafico.setOption({
      animationDuration: 900, animationEasing: 'cubicOut', animationDurationUpdate: 500,
      grid: { left: 8, right: 8, top: 44, bottom: 4, containLabel: true },
      legend: { type: 'scroll', top: 0, left: 0, right: 0, icon: 'roundRect', itemWidth: 12, itemHeight: 8, textStyle: { ...tipo, fontSize: 12, color: '#3a464e' } },
      tooltip: {
        trigger: 'axis', axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(0,112,152,.06)' } },
        formatter: globo, backgroundColor: '#fff', borderColor: 'rgba(0,112,152,.18)', padding: 0,
        extraCssText: 'box-shadow:0 12px 32px rgba(0,112,152,.18);border-radius:8px;',
      },
      xAxis: { type: 'category', data: dias, axisTick: { show: false }, axisLine: { lineStyle: { color: '#d5dde2' } },
        axisLabel: { ...tipo, interval: (i) => i === 0 || (i + 1) % cadaCuanto === 0, formatter: (v) => `${v} ${mes}` } },
      yAxis: [
        { type: 'value', splitNumber: 4, axisLabel: { ...tipo, formatter: corto }, splitLine: { lineStyle: { color: '#edf2f5' } } },
        { type: 'value', splitNumber: 4, axisLabel: { ...tipo, formatter: corto, color: '#007098' }, splitLine: { show: false } },
      ],
      series: [...barras, acumulado],
    }, { notMerge: true });
  }

  /** Curva de tendencia de una tarjeta: línea y relleno a todo el ancho (los null quedan fuera). */
  function minigrafico(valores) {
    const W = 200;
    const H = 44;
    const raiz = svg('svg', { class: 'fac-mini', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
    const datos = valores.map((v, i) => [i, v]).filter(([, v]) => v != null);
    if (datos.length < 2) return raiz;
    const max = Math.max(...datos.map(([, v]) => v)) || 1;
    const min = Math.min(0, ...datos.map(([, v]) => v));
    const ultimo = Math.max(1, valores.length - 1);
    const pts = datos.map(([i, v]) => [(i / ultimo) * W, H - 3 - ((v - min) / (max - min || 1)) * (H - 8)]);
    const linea = curva(pts);
    raiz.append(
      svg('path', { d: `${linea} L${pts.at(-1)[0].toFixed(1)} ${H} L${pts[0][0].toFixed(1)} ${H} Z`, fill: 'currentColor', 'fill-opacity': '.14' }),
      svg('path', { d: linea, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke', 'stroke-linecap': 'round' }));
    return raiz;
  }

  let tiles = null;
  function pintarTiles() {
    const tile = (etiqueta, icono, principal = false) => {
      const valor = el('p', { class: 'fac-tile-valor', text: '—' });
      const delta = el('span', { class: 'fac-delta' });
      const previo = el('p', { class: 'fac-tile-previo' });
      const mini = el('span', { class: 'fac-tile-mini' });
      const nodo = el('article', { class: `fac-tile${principal ? ' principal' : ''}` },
        el('div', { class: 'fac-tile-arriba' },
          el('span', { class: 'fac-tile-icono' }, P.icono(icono)),
          el('span', { class: 'fac-tile-etiqueta', text: etiqueta })),
        el('div', { class: 'fac-tile-cifra' }, valor, delta), previo, mini);
      return { nodo, valor, delta, previo, mini };
    };
    tiles = {
      monto: tile('Total facturado', 'i-dollar', true), ventas: tile('Total ventas', 'i-cart'),
      valor: tile('Valor promedio por venta', 'i-trend'), cpa: tile('CPA promedio', 'i-target'),
    };
    $('#fac-tiles').replaceChildren(...Object.values(tiles).map((t) => t.nodo));
  }

  /** Variación vs. el mes anterior y su valor como referencia. `menosEsMejor`: en costos, bajar es bueno. */
  function variacion(t, actual, previo, formato, menosEsMejor = false) {
    const mesAnt = P.nombreMes(anterior.mes);
    t.previo.textContent = previo > 0 ? `${mesAnt[0].toUpperCase()}${mesAnt.slice(1)}: ${formato(previo)}` : `Sin datos de ${mesAnt}`;
    if (!(previo > 0) || !(actual > 0)) {
      t.delta.className = 'fac-delta';
      t.delta.textContent = '—';
      t.delta.title = `Sin datos de ${mesAnt} para comparar`;
      return;
    }
    const pct = ((actual - previo) / previo) * 100;
    const bien = menosEsMejor ? pct < 0 : pct > 0;
    t.delta.className = `fac-delta ${Math.abs(pct) < 0.05 ? '' : bien ? 'bien' : 'mal'}`;
    t.delta.textContent = `${pct >= 0 ? '↑' : '↓'} ${Math.abs(pct).toFixed(1)}%`;
    t.delta.title = `Frente a ${mesAnt}`;
  }

  /** Viñetas encima del gráfico: total del mes y lo de cada cuenta, con su parte del total. */
  function pintarCuentas(por, total) {
    // Gasto según el informe mensual de Google Ads, debajo de cada monto (solo si hay informe del mes).
    const google = (centavos) => (gastoGoogle
      ? el('small', { class: 'fac-vineta-google', text: `Google Ads: ${centavos ? dinero(centavos) : '—'}` }) : null);
    const totalGoogle = gastoGoogle ? Object.values(gastoGoogle).reduce((s, v) => s + v, 0) : 0;
    const vTotal = el('li', { class: 'fac-vineta total' },
      el('span', { text: `Total de ${P.nombreMes(mesActual)}` }), el('b', { text: dinero(total) }),
      el('small', { text: `${cuentas.length} ${cuentas.length === 1 ? 'cuenta' : 'cuentas'}` }), google(totalGoogle));
    $('#fac-cuentas').replaceChildren(vTotal, ...cuentas.map((c, i) => {
      const parte = total ? (por[i].monto / total) * 100 : 0;
      const barra = el('i', { class: 'fac-vineta-barra' }, el('i'));
      barra.firstChild.style.width = `${parte}%`;
      const nodo = el('li', { class: 'fac-vineta' },
        el('span', { text: c.nombre }), el('b', { text: dinero(por[i].monto) }),
        el('small', { text: total ? `${parte.toFixed(1)}% del mes` : '—' }), google(gastoGoogle?.[c.clave]), barra);
      return P.colorCuenta(nodo, c.color);
    }));
  }

  function pintarKpis(por, puntos, filas, ventas) {
    if (!tiles) return;
    const total = por.reduce((s, p) => s + p.monto, 0);
    tiles.monto.valor.textContent = dinero(total);
    tiles.ventas.valor.textContent = entero(ventas);
    tiles.valor.valor.textContent = ventas ? dinero(total / ventas) : '—';
    tiles.cpa.valor.textContent = puntos > 0 ? dinero((total * 100) / puntos) : '—';
    const ptsAnt = aCent(anterior.puntos) || 0;
    const cpa = (m, pts) => (pts > 0 ? (m * 100) / pts : 0);
    variacion(tiles.monto, total, anterior.monto_centavos, dinero);
    variacion(tiles.ventas, ventas, anterior.ventas, entero);
    variacion(tiles.valor, ventas ? total / ventas : 0, anterior.ventas ? anterior.monto_centavos / anterior.ventas : 0, dinero, true);
    variacion(tiles.cpa, cpa(total, puntos), cpa(anterior.monto_centavos, ptsAnt), dinero, true);

    // Gráfico grande: lo de cada día. Tarjetas: cómo evoluciona cada cifra a lo largo del mes
    // (acumulados y promedios acumulados, que se leen mejor que los picos diarios).
    let corrido = 0;
    const dias = diasSerie(filas).map((f) => {
      const totalDia = f.por.reduce((s, p) => s + p.monto, 0);
      corrido += totalDia;
      return { fecha: f.fecha, dia: Number(f.fecha.slice(8, 10)), por: f.por.map((p) => p.monto), acumulado: corrido,
        total: totalDia, ventas: ventasDeFila(f), puntos: f.puntos };
    });
    let m = 0; let v = 0; let pt = 0;
    const acum = dias.map((d) => { m += d.total; v += d.ventas; pt += d.puntos; return { m, v, pt }; });
    tiles.monto.mini.replaceChildren(minigrafico(acum.map((a) => a.m)));
    tiles.ventas.mini.replaceChildren(minigrafico(acum.map((a) => a.v)));
    tiles.valor.mini.replaceChildren(minigrafico(acum.map((a) => (a.v ? a.m / a.v : null))));
    tiles.cpa.mini.replaceChildren(minigrafico(acum.map((a) => (a.pt > 0 ? cpa(a.m, a.pt) : null))));
    pintarCuentas(por, total);
    pintarGrafico(dias);
  }

  // ---------- filtros de la tabla ----------
  const visible = (tr) => tr && !tr.hidden;
  function aplicarFiltros() {
    const q = $('#f-dia').value.trim().toLowerCase();
    const modo = $('#f-dias').value;
    let quedan = 0;
    for (const tr of $('#tbody').rows) {
      const dia = String(Number(tr.dataset.fecha.slice(8, 10)));
      const semana = tr.querySelector('.fac-dia').textContent;
      const coincide = !q || dia === q.replace(/^0+/, '') || semana.startsWith(q);
      const datos = tr.classList.contains('con-datos');
      tr.hidden = !(coincide && (!modo || (modo === 'con' ? datos : !datos)));
      if (!tr.hidden) quedan += 1;
    }
    $('#fac-vacio').hidden = quedan > 0;
    // Con una cuenta elegida solo quedan sus columnas (y las de totales).
    const solo = $('#f-cuenta').value;
    for (const c of $('#tabla').querySelectorAll('[data-c]')) c.hidden = Boolean(solo) && c.dataset.c !== solo;
  }

  // ---------- estado ----------
  function pintarEstado(texto, clase = '') {
    const e = $('#estado');
    e.textContent = texto;
    e.className = `fac-estado ${clase}`;
  }
  function estadoGuardado(actualizado, por) {
    pintarEstado(actualizado ? `Guardado · ${por || ''} · ${P.fechaHora(actualizado)}` : 'Sin datos guardados en este mes');
  }
  function marcarSucio(si) {
    sucio = si;
    if (si && !guardando) pintarEstado('Cambios sin guardar', 'sucio');
  }

  // ---------- edición ----------
  function alCambiar(input) {
    recalcularFila(input.closest('tr'));
    recalcularTotales();
    marcarSucio(true);
  }

  function mover(input, filas) {
    const tr = input.closest('tr');
    let destino = tr;
    for (let i = 0; i < Math.abs(filas); i++) {
      do destino = filas > 0 ? destino?.nextElementSibling : destino?.previousElementSibling;
      while (destino && !visible(destino));
    }
    destino?.querySelector(`input[data-col="${input.dataset.col}"]`)?.focus();
  }

  function pegar(e) {
    const texto = e.clipboardData?.getData('text/plain') ?? '';
    if (!/[\t\n]/.test(texto.trim())) return; // un solo valor: pegado normal
    e.preventDefault();
    const filas = texto.replace(/\r/g, '').replace(/\n$/, '').split('\n').map((f) => f.split('\t'));
    const inicio = e.target;
    const col0 = Number(inicio.dataset.col);
    let tr = inicio.closest('tr');
    for (const fila of filas) {
      if (!tr) break;
      fila.forEach((v, j) => {
        const inp = tr.querySelector(`input[data-col="${col0 + j}"]`);
        if (inp) { inp.value = v.trim(); formatear(inp); }
      });
      recalcularFila(tr);
      do tr = tr.nextElementSibling; while (tr && !visible(tr));
    }
    recalcularTotales();
    marcarSucio(true);
    guardar();
  }

  function iniciarEdicion() {
    const cuerpo = $('#tbody');
    cuerpo.addEventListener('input', (e) => { if (e.target.matches('input')) alCambiar(e.target); });
    cuerpo.addEventListener('focusin', (e) => {
      const inp = e.target;
      if (!inp.matches('input') || inp.getAttribute('aria-invalid') === 'true') return;
      inp.value = limpio(inp.value);
      inp.select();
    });
    cuerpo.addEventListener('focusout', (e) => {
      if (!e.target.matches('input')) return;
      formatear(e.target);
      guardar();
    });
    cuerpo.addEventListener('paste', (e) => { if (e.target.matches('input')) pegar(e); });
    cuerpo.addEventListener('keydown', (e) => {
      const inp = e.target;
      if (!inp.matches('input')) return;
      if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); mover(inp, e.shiftKey && e.key === 'Enter' ? -1 : 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); mover(inp, -1); }
      else if (e.key === 'Escape') inp.blur();
    });
  }

  // ---------- cargar y guardar ----------
  async function cargar(mes) {
    const datos = await P.api(`api/facturacion${mes ? `?mes=${encodeURIComponent(mes)}` : ''}`);
    cuentas = datos.cuentas;
    anterior = datos.anterior;
    gastoGoogle = datos.gasto_google || null;
    mesActual = datos.mes;
    base = datos.actualizado;
    // El mes se elige arriba o en los filtros de la tabla: los dos selectores van sincronizados.
    for (const id of ['#mes', '#f-mes']) {
      $(id).replaceChildren(...datos.meses.map((m) => el('option', {
        value: m, selected: m === datos.mes ? true : null,
        text: `${P.nombreMes(m)} ${m.slice(0, 4)}`,
      })));
    }
    hoyMes = datos.hoy;
    const elegida = $('#f-cuenta').value;
    $('#f-cuenta').replaceChildren(el('option', { value: '', text: 'Todas las cuentas' }),
      ...cuentas.map((c) => el('option', { value: c.clave, text: c.nombre, selected: c.clave === elegida ? true : null })));
    pintarCabecera();
    pintarTiles();
    pintarCuerpo(datos);
    aplicarFiltros();
    marcarSucio(false);
    estadoGuardado(datos.actualizado, datos.actualizado_por);
    const url = new URL(window.location.href);
    url.searchParams.set('mes', datos.mes);
    window.history.replaceState(null, '', url);
  }

  function recogerDias() {
    const dias = [];
    for (const tr of $('#tbody').rows) {
      const dia = { fecha: tr.dataset.fecha, cuentas: {}, puntos: null, ventas: null };
      for (const c of cuentas) {
        const m = aCent(tr.querySelector(`input[data-cuenta="${c.clave}"][data-campo="monto"]`).value);
        const v = aEntero(tr.querySelector(`input[data-cuenta="${c.clave}"][data-campo="ventas"]`).value);
        if (m != null || v != null) dia.cuentas[c.clave] = { monto: m == null ? null : centATexto(m), ventas: v };
      }
      const pt = aCent(tr.querySelector('input[data-campo="puntos"]').value);
      if (pt != null) dia.puntos = centATexto(pt);
      dia.ventas = aEntero(tr.querySelector('input[data-campo="vtotal"]').value);
      if (Object.keys(dia.cuentas).length || dia.puntos != null || dia.ventas != null) dias.push(dia);
    }
    return dias;
  }

  /** Guarda el mes si hay cambios. Si ya hay un guardado en curso, se repite al terminar. */
  async function guardar() {
    if (!sucio) return;
    if (guardando) { otraVez = true; return; }
    if ($('#tbody input[aria-invalid="true"]')) {
      pintarEstado('Sin guardar: hay una cifra no válida (en rojo). Usa punto para los decimales.', 'sucio');
      return;
    }
    guardando = true;
    sucio = false;
    pintarEstado('Guardando…');
    try {
      const r = await P.api(`api/facturacion/${mesActual}`, { method: 'PUT', json: { dias: recogerDias(), base } });
      base = r.actualizado;
      if (!sucio) estadoGuardado(r.actualizado, P.usuario);
    } catch (e) {
      sucio = true;
      otraVez = false;
      pintarEstado('No se pudo guardar', 'sucio');
      if (e.status !== 401) P.avisar(e.message);
    } finally {
      guardando = false;
    }
    if (otraVez) { otraVez = false; guardar(); }
  }

  async function iniciar() {
    try {
      const yo = await P.iniciarPagina({ soloAdmin: true });
      P.usuario = yo.username;
    } catch (_) { return; }
    document.title = `Facturación · ${P.empresa}`;
    iniciarEdicion();
    for (const id of ['#f-dia', '#f-dias', '#f-cuenta']) $(id).addEventListener('input', aplicarFiltros);
    let tam = 0;
    new ResizeObserver(([e]) => {
      const t = Math.round(e.contentRect.width);
      if (t === tam) return;
      tam = t;
      if (!grafico) { pintarGrafico(); return; } // estaba oculto (móvil) y ahora se ve
      grafico.resize();
      if ((t < 560) !== estrecho) pintarGrafico();
    }).observe($('#fac-area'));
    const cambiarMes = (e) => {
      if ((sucio || guardando) && !window.confirm('Hay cambios sin guardar en este mes. ¿Cambiar de mes y perderlos?')) {
        e.target.value = mesActual;
        return;
      }
      cargar(e.target.value).catch((err) => P.avisar(`No se pudo cargar: ${err.message}`));
    };
    $('#mes').addEventListener('change', cambiarMes);
    $('#f-mes').addEventListener('change', cambiarMes);
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (document.activeElement?.matches('#tbody input')) document.activeElement.blur(); // el blur guarda
        else guardar();
      }
    });
    window.addEventListener('beforeunload', (e) => { if (sucio || guardando) e.preventDefault(); });
    const mes = new URLSearchParams(window.location.search).get('mes');
    try {
      await cargar(/^\d{4}-\d{2}$/.test(mes || '') ? mes : null);
    } catch (e) {
      if (e.status !== 401) P.avisar(`No se pudo cargar la facturación: ${e.message}`);
    }
  }

  iniciar();
})();
