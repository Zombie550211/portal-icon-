/* Gráficas del inicio con ECharts (vendor/echarts-5.5.1.min.js): inversión acumulada del mes,
   reparto por cuenta y anillo de conciliación. inicio.js les pasa los datos ya preparados.
   La CSP no permite estilos en línea: los globos se arman con nodos (Portal.el) y el color
   se pone por CSSOM. Cada gráfica se crea una vez por caja y luego solo se actualiza. */
(() => {
  'use strict';
  const P = window.Portal;
  const { el } = P;
  const NUM = 'Inter, system-ui, sans-serif';
  const AZUL = '#007098';
  const AZUL_OSCURO = '#003e55';
  const CLARO = '#30a0c8';
  const GRIS = '#b6c1c8';
  const instancias = new Map();

  const ec = () => window.echarts;
  const corto = (dolares) => (dolares >= 1000
    ? `$${(dolares / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })}K` : `$${Math.round(dolares)}`);
  const vertical = (arriba, abajo) => new (ec().graphic.LinearGradient)(0, 0, 0, 1, [{ offset: 0, color: arriba }, { offset: 1, color: abajo }]);

  function instancia(caja) {
    let g = instancias.get(caja);
    if (!g) {
      g = ec().init(caja, null, { renderer: 'canvas' });
      instancias.set(caja, g);
      new ResizeObserver(() => g.resize()).observe(caja);
    }
    return g;
  }

  const globoBase = { backgroundColor: '#fff', borderColor: 'rgba(0,112,152,.18)', padding: 0,
    extraCssText: 'box-shadow:0 12px 32px rgba(0,112,152,.18);border-radius:8px;' };
  function fila(color, texto, valor, clase = '') {
    const punto = el('i');
    if (color) punto.style.background = color;
    return el('div', { class: `fac-tip-fila ${clase}` }, color ? punto : null, el('span', { text: texto }), el('b', { text: valor }));
  }

  /** Acumulado del mes contra el mes anterior, con lo pagado cada día en barras.
      d = { dias, actual: [acumulado|null], anterior: [acumulado|null], pagos: [pagado del día|null],
            fechas: [iso], nombreActual, nombreAnterior, etiquetaDia? } (montos en centavos).
      Las barras van del celeste al azul profundo según el monto y el mejor día sale en ámbar;
      el último pago late y una línea marca dónde cerró el mes anterior. */
  const RAMPA = ['#a3d7ec', '#6cbfe0', '#30a0c8', '#1f88ad', '#007098'];
  const DORADO = '#f59e0b';
  function area(caja, d) {
    if (!ec()) return;
    const g = instancia(caja);
    const ultimo = d.actual.reduce((u, v, i) => (v != null ? i : u), -1);
    const estrecho = caja.clientWidth < 520;
    const maxPago = Math.max(0, ...d.pagos.map((v) => v || 0));
    const mejor = maxPago ? d.pagos.indexOf(maxPago) : -1;
    const cierreAnterior = [...d.anterior].reverse().find((v) => v != null);
    const colorPago = (v, i) => {
      const c = i === mejor ? DORADO : RAMPA[Math.min(RAMPA.length - 1, Math.floor((v / maxPago) * RAMPA.length))];
      return vertical(c, ec().color.modifyAlpha(c, 0.35));
    };

    const actual = {
      name: d.nombreActual, type: 'line', smooth: 0.3, smoothMonotone: 'x', z: 4, symbol: 'circle',
      showSymbol: true, showAllSymbol: true,
      lineStyle: { width: 4, color: new (ec().graphic.LinearGradient)(0, 0, 1, 0,
        [{ offset: 0, color: CLARO }, { offset: 0.6, color: AZUL }, { offset: 1, color: AZUL_OSCURO }]),
        shadowBlur: 16, shadowColor: 'rgba(0,112,152,.45)', shadowOffsetY: 10 },
      itemStyle: { color: AZUL, borderColor: '#fff', borderWidth: 2.5 },
      areaStyle: { color: new (ec().graphic.LinearGradient)(0, 0, 0, 1, [
        { offset: 0, color: 'rgba(48,160,200,.42)' }, { offset: 0.55, color: 'rgba(48,160,200,.12)' }, { offset: 1, color: 'rgba(48,160,200,0)' }]) },
      emphasis: { scale: 1.7 },
      data: d.actual.map((v, i) => (v == null ? null : { value: v / 100, symbolSize: d.pagos[i] ? 9 : 0 })),
      endLabel: { show: ultimo >= 0, formatter: ({ value }) => corto(value), fontFamily: NUM, fontWeight: 700, fontSize: 13,
        color: '#fff', backgroundColor: AZUL_OSCURO, padding: [5, 9], borderRadius: 5, offset: [6, 0] },
      animationDuration: 1600, animationEasing: 'cubicInOut',
    };
    if (cierreAnterior) {
      actual.markLine = {
        silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#8f9ca6', width: 1.2 },
        label: { position: 'insideStartTop', formatter: `Cierre de ${d.nombreAnterior}: ${corto(cierreAnterior / 100)}`,
          fontFamily: NUM, fontSize: 11, fontWeight: 600, color: '#53616b' },
        data: [{ yAxis: cierreAnterior / 100 }],
      };
    }

    const pagos = {
      name: 'Pagado ese día', type: 'bar', yAxisIndex: 1, barMaxWidth: 14, barMinHeight: 3,
      itemStyle: { borderRadius: [5, 5, 0, 0] },
      emphasis: { itemStyle: { shadowBlur: 14, shadowColor: 'rgba(0,112,152,.35)' } },
      data: d.pagos.map((v, i) => (v ? { value: v / 100, itemStyle: { color: colorPago(v, i) } } : null)),
      animationDelay: (i) => 300 + i * 28, animationEasing: 'elasticOut', animationDuration: 1200,
    };
    if (mejor >= 0) {
      pagos.markPoint = {
        symbol: 'pin', symbolSize: 44, itemStyle: { color: DORADO, shadowBlur: 8, shadowColor: 'rgba(245,158,11,.45)' },
        label: { formatter: () => corto(maxPago / 100), fontFamily: NUM, fontSize: 10, fontWeight: 700, color: '#fff' },
        data: [{ name: 'Mejor día', coord: [mejor, maxPago / 100] }],
        animationDelay: 1300,
      };
    }

    const series = [
      pagos,
      { name: d.nombreAnterior, type: 'line', smooth: 0.3, smoothMonotone: 'x', symbol: 'none', z: 3,
        lineStyle: { width: 2, color: GRIS, type: [6, 4] }, data: d.anterior.map((v) => (v == null ? null : v / 100)) },
      actual,
    ];
    if (ultimo >= 0) {
      series.push({
        name: 'Último pago', type: 'effectScatter', z: 5, silent: true, symbolSize: 11,
        rippleEffect: { scale: 4, brushType: 'stroke', period: 2.6 },
        itemStyle: { color: AZUL, shadowBlur: 10, shadowColor: 'rgba(0,112,152,.6)' },
        data: [[ultimo, d.actual[ultimo] / 100]], animationDelay: 1500,
      });
    }

    g.setOption({
      animationDuration: 1100, animationEasing: 'cubicOut', animationDurationUpdate: 500,
      grid: { left: 6, right: 56, top: 22, bottom: 2, containLabel: true },
      tooltip: {
        ...globoBase, trigger: 'axis', axisPointer: { type: 'line', lineStyle: { color: CLARO, width: 1.5, type: 'dashed' } },
        formatter: (ps) => {
          const i = ps[0].dataIndex;
          const caja2 = el('div', { class: 'fac-tip' }, el('strong', { text: P.fechaLarga(d.fechas[i]) }));
          if (d.pagos[i]) caja2.append(fila(i === mejor ? DORADO : CLARO, `${d.etiquetaDia || 'Pagado ese día'}${i === mejor ? ' (mejor día)' : ''}`, P.dinero(d.pagos[i])));
          if (d.actual[i] != null) caja2.append(fila(AZUL, `Acumulado ${d.nombreActual}`, P.dinero(d.actual[i]), 'fac-tip-total'));
          else if (i < d.dias) caja2.append(el('span', { class: 'fac-tip-nada', text: 'Todavía no llega' }));
          if (d.anterior[i] != null) caja2.append(fila(GRIS, d.nombreAnterior, P.dinero(d.anterior[i])));
          return caja2;
        },
      },
      xAxis: {
        type: 'category', boundaryGap: true, data: d.fechas.map((_, i) => i + 1),
        axisTick: { show: false }, axisLine: { lineStyle: { color: '#d5dde2' } },
        axisLabel: { fontFamily: NUM, color: '#62707a', fontSize: 11, interval: (i) => i === 0 || (i + 1) % (estrecho ? 10 : 5) === 0 },
      },
      yAxis: [
        { type: 'value', splitNumber: 4, axisLabel: { fontFamily: NUM, color: '#62707a', fontSize: 11, formatter: corto },
          splitLine: { lineStyle: { color: '#edf2f5' } } },
        { type: 'value', show: false, max: (v) => v.max * 1.9, axisLabel: { show: false }, splitLine: { show: false } },
      ],
      series,
    }, { notMerge: true });
  }

  /** Ventas por mes en barras (el globo trae también la inversión y el costo por venta).
      d = { meses: [{ mes 'AAAA-MM', etiqueta, ventas, inversion_centavos }], elegido: 'AAAA-MM' }.
      El mes elegido va en azul profundo, el mejor mes en ámbar y el resto en celeste. */
  function ventasMes(caja, d) {
    if (!ec()) return;
    const g = instancia(caja);
    const estrecho = caja.clientWidth < 520;
    const maxV = Math.max(0, ...d.meses.map((m) => m.ventas));
    const mejor = maxV ? d.meses.findIndex((m) => m.ventas === maxV) : -1;
    const elegido = d.meses.findIndex((m) => m.mes === d.elegido);
    const colorBarra = (i) => {
      const c = i === elegido ? AZUL_OSCURO : i === mejor ? DORADO : CLARO;
      return vertical(c, ec().color.modifyAlpha(c, 0.45));
    };
    const entero = (n) => Number(n).toLocaleString('en-US');

    g.setOption({
      animationDuration: 1100, animationEasing: 'cubicOut', animationDurationUpdate: 500,
      grid: { left: 6, right: 6, top: 30, bottom: 2, containLabel: true },
      tooltip: {
        ...globoBase, trigger: 'axis', axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(0,112,152,.06)' } },
        formatter: (ps) => {
          const m = d.meses[ps[0].dataIndex];
          const caja2 = el('div', { class: 'fac-tip' }, el('strong', { text: m.etiquetaLarga }));
          caja2.append(fila(colorBarraPlano(ps[0].dataIndex), `Ventas${ps[0].dataIndex === mejor ? ' (mejor mes)' : ''}`, entero(m.ventas)));
          caja2.append(fila(GRIS, 'Inversión', P.dinero(m.inversion_centavos)));
          caja2.append(fila(null, 'Costo por venta', m.ventas ? P.dinero(Math.round(m.inversion_centavos / m.ventas)) : '—', 'fac-tip-total'));
          return caja2;
        },
      },
      xAxis: {
        type: 'category', data: d.meses.map((m) => m.etiqueta),
        axisTick: { show: false }, axisLine: { lineStyle: { color: '#d5dde2' } },
        axisLabel: { fontFamily: NUM, color: '#62707a', fontSize: 11, interval: estrecho ? 1 : 0 },
      },
      yAxis: { type: 'value', splitNumber: 4, minInterval: 1, axisLabel: { fontFamily: NUM, color: '#62707a', fontSize: 11 },
        splitLine: { lineStyle: { color: '#edf2f5' } } },
      series: [
        { name: 'Ventas', type: 'bar', barMaxWidth: 38, barMinHeight: 2,
          itemStyle: { borderRadius: [6, 6, 0, 0] },
          emphasis: { itemStyle: { shadowBlur: 14, shadowColor: 'rgba(0,112,152,.35)' } },
          label: { show: !estrecho, position: 'top', fontFamily: NUM, fontSize: 11, fontWeight: 700, color: '#2b3a44',
            formatter: ({ value }) => (value ? entero(value) : '') },
          data: d.meses.map((m, i) => ({ value: m.ventas, itemStyle: { color: colorBarra(i) } })),
          animationDelay: (i) => i * 45 },
      ],
    }, { notMerge: true });

    function colorBarraPlano(i) { return i === elegido ? AZUL_OSCURO : i === mejor ? DORADO : CLARO; }
  }

  /** Dona del reparto por cuenta. segs = [{ nombre, valor (centavos), color, recibos }].
      alPasar(seg|null) avisa a inicio.js para cambiar el texto del centro. */
  function dona(caja, segs, total, alPasar) {
    if (!ec()) return;
    const g = instancia(caja);
    g.off('mouseover'); g.off('mouseout');
    g.on('mouseover', (e) => alPasar?.(segs[e.dataIndex]));
    g.on('mouseout', () => alPasar?.(null));
    g.setOption({
      animationDuration: 1000, animationEasing: 'cubicOut', animationDurationUpdate: 500,
      tooltip: {
        ...globoBase, trigger: 'item',
        formatter: ({ dataIndex }) => {
          const s = segs[dataIndex];
          return el('div', { class: 'fac-tip' }, el('strong', { text: s.nombre }),
            fila(s.color, 'Monto', P.dinero(s.valor)),
            fila(null, 'Parte del mes', `${Math.round((s.valor / total) * 100)}%`),
            s.detalle ? fila(null, s.detalle[0], s.detalle[1]) : fila(null, 'Recibos', String(s.recibos)));
        },
      },
      series: [{
        type: 'pie', radius: ['60%', '88%'], center: ['50%', '50%'], padAngle: segs.length > 1 ? 2.5 : 0,
        avoidLabelOverlap: false, label: { show: false }, labelLine: { show: false },
        itemStyle: { borderRadius: 6, shadowBlur: 10, shadowColor: 'rgba(0,62,85,.12)' },
        emphasis: { scale: true, scaleSize: 9, itemStyle: { shadowBlur: 22, shadowColor: 'rgba(0,62,85,.3)' } },
        animationType: 'expansion',
        data: segs.map((s) => ({ name: s.nombre, value: s.valor / 100,
          itemStyle: { color: vertical(s.color, ec().color.modifyAlpha(s.color, 0.72)) } })),
      }],
    }, { notMerge: true });
  }

  /** Anillo de conciliación: pct de 0 a 100. */
  function anillo(caja, pct, hayDatos) {
    if (!ec()) return;
    const g = instancia(caja);
    g.setOption({
      animationDuration: 1300, animationEasing: 'cubicOut', animationDurationUpdate: 700,
      series: [{
        type: 'gauge', startAngle: 90, endAngle: -270, min: 0, max: 100, radius: '96%',
        pointer: { show: false }, axisTick: { show: false }, splitLine: { show: false }, axisLabel: { show: false },
        axisLine: { lineStyle: { width: 13, color: [[1, '#e5f3ea']] } },
        progress: { show: true, roundCap: true, width: 13,
          itemStyle: { color: new (ec().graphic.LinearGradient)(0, 0, 1, 1, [{ offset: 0, color: '#4ade80' }, { offset: 1, color: '#15803d' }]),
            shadowBlur: 10, shadowColor: 'rgba(21,128,61,.35)' } },
        title: { show: true, offsetCenter: [0, '30%'], fontFamily: NUM, fontSize: 11, color: '#62707a' },
        detail: { valueAnimation: true, offsetCenter: [0, '-8%'], fontFamily: '"Source Serif 4", Georgia, serif',
          fontSize: 25, fontWeight: 700, color: AZUL_OSCURO, formatter: (v) => (hayDatos ? `${Math.round(v)}%` : '—') },
        data: [{ value: pct, name: 'conciliado' }],
      }],
    });
  }

  window.GraficosInicio = { area, ventasMes, dona, anillo };
})();
