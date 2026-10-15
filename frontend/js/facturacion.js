/* Facturación: tabla diaria editable (monto y ventas por cuenta, y puntos del día).
   Todo se calcula en centavos (y los puntos en centésimas) para no arrastrar errores de float.
   El mes se guarda entero con un solo PUT; `base` evita pisar lo que otro guardó mientras tanto. */
(() => {
  'use strict';
  const P = window.Portal;
  const { $, el } = P;
  const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
  const NUM_RE = /^\d{1,9}(?:\.\d{1,2})?$/;

  let cuentas = [];
  let mesActual = '';
  let base = null;
  let sucio = false;
  let guardando = false;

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

  /** Lo que muestra una celda sin foco. */
  function formatear(input) {
    const tipo = input.dataset.campo;
    const v = tipo === 'ventas' ? aEntero(input.value) : aCent(input.value);
    input.setAttribute('aria-invalid', String(Number.isNaN(v)));
    if (v == null || Number.isNaN(v)) return;
    input.value = tipo === 'ventas' ? entero(v) : tipo === 'puntos' ? puntosTexto(v) : miles(v);
  }
  const valor = (input) => (input.dataset.campo === 'ventas' ? aEntero(input.value) : aCent(input.value));
  const num = (input) => { const v = valor(input); return Number.isNaN(v) || v == null ? 0 : v; };

  // ---------- tabla ----------
  function diasDelMes(mes) {
    const [a, m] = mes.split('-').map(Number);
    const n = new Date(Date.UTC(a, m, 0)).getUTCDate();
    return Array.from({ length: n }, (_, i) => `${mes}-${String(i + 1).padStart(2, '0')}`);
  }

  function celdaInput(campo, etiqueta, extra = {}) {
    return el('td', { class: 'fac-in' }, el('input', {
      type: 'text', inputmode: campo === 'ventas' ? 'numeric' : 'decimal', autocomplete: 'off',
      'data-campo': campo, 'aria-label': etiqueta, spellcheck: 'false', ...extra,
    }));
  }
  const celdaCalc = (clase) => el('td', { class: `fac-calc ${clase || ''}` });

  function pintarCabecera() {
    const grupos = el('tr', {},
      el('th', { class: 'fac-fecha', rowspan: '2', scope: 'col', text: 'Fecha' }),
      ...cuentas.map((c) => P.colorCuenta(el('th', { class: 'fac-grupo', colspan: '3', scope: 'colgroup' },
        el('span', { text: c.nombre })), c.color)),
      el('th', { class: 'fac-grupo fac-grupo-total', colspan: '5', scope: 'colgroup', text: 'Totales' }));
    const sub = (texto, clase) => el('th', { scope: 'col', class: clase || '', text: texto });
    const columnas = el('tr', {},
      ...cuentas.flatMap(() => [sub('Monto'), sub('Ventas'), sub('Valor venta', 'fac-sep')]),
      sub('Total día', 'fac-t'), sub('Ventas', 'fac-t'), sub('Valor venta', 'fac-t'), sub('Puntos', 'fac-t'), sub('CPA puntos', 'fac-t'));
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
        tr.append(m, v, celdaCalc('fac-sep'));
      }
      const pt = celdaInput('puntos', `Puntos, ${corta}`);
      if (guardado.puntos != null) pt.firstChild.value = guardado.puntos;
      tr.append(celdaCalc('fac-t'), celdaCalc('fac-t'), celdaCalc('fac-t'), pt, celdaCalc('fac-t'));
      tr.querySelectorAll('input').forEach(formatear);
      return tr;
    });
    $('#tbody').replaceChildren(...filas);
    // Índice de columna editable: Enter/flechas y el pegado lo usan para moverse.
    filas.forEach((tr) => tr.querySelectorAll('input').forEach((inp, i) => { inp.dataset.col = String(i); }));
    filas.forEach(recalcularFila);

    const pie = el('tr', {}, el('th', { class: 'fac-fecha', scope: 'row', text: 'Totales' }),
      ...cuentas.flatMap(() => [celdaCalc(), celdaCalc(), celdaCalc('fac-sep')]),
      celdaCalc('fac-t'), celdaCalc('fac-t'), celdaCalc('fac-t'), celdaCalc('fac-t'), celdaCalc('fac-t'));
    $('#tfoot').replaceChildren(pie);
    recalcularTotales();
  }

  const dinero = (c) => P.dinero(Math.round(c));
  const division = (centavos, entre) => (entre > 0 ? dinero(centavos / entre) : '');

  /** Valores de una fila: [{monto, ventas} por cuenta], puntos (centésimas). */
  function leerFila(tr) {
    const por = cuentas.map((c) => ({
      monto: num(tr.querySelector(`input[data-cuenta="${c.clave}"][data-campo="monto"]`)),
      ventas: num(tr.querySelector(`input[data-cuenta="${c.clave}"][data-campo="ventas"]`)),
    }));
    return { por, puntos: num(tr.querySelector('input[data-campo="puntos"]')) };
  }

  /** Escribe las celdas calculadas de una fila (o del pie) a partir de los totales. */
  function escribirCalculos(celdas, por, puntos, esPie) {
    let i = 0;
    let total = 0;
    let ventas = 0;
    for (const p of por) {
      if (esPie) {
        celdas[i].textContent = p.monto ? dinero(p.monto) : '—';
        celdas[i + 1].textContent = p.ventas ? entero(p.ventas) : '—';
        i += 2;
      }
      celdas[i].textContent = division(p.monto, p.ventas);
      i += 1;
      total += p.monto;
      ventas += p.ventas;
    }
    celdas[i].textContent = total ? dinero(total) : '';
    celdas[i + 1].textContent = ventas ? entero(ventas) : '';
    celdas[i + 2].textContent = division(total, ventas);
    if (esPie) { celdas[i + 3].textContent = puntos ? puntosTexto(puntos) : ''; i += 1; }
    // CPA = total del día ÷ puntos (puntos en centésimas).
    celdas[i + 3].textContent = puntos > 0 ? dinero((total * 100) / puntos) : '';
  }

  function recalcularFila(tr) {
    const { por, puntos } = leerFila(tr);
    tr.classList.toggle('con-datos', por.some((p) => p.monto || p.ventas) || puntos > 0);
    escribirCalculos([...tr.querySelectorAll('.fac-calc')], por, puntos, false);
  }

  function recalcularTotales() {
    const filas = [...$('#tbody').rows].map(leerFila);
    const por = cuentas.map((_, i) => ({
      monto: filas.reduce((s, f) => s + f.por[i].monto, 0),
      ventas: filas.reduce((s, f) => s + f.por[i].ventas, 0),
    }));
    const puntos = filas.reduce((s, f) => s + f.puntos, 0);
    escribirCalculos([...$('#tfoot').querySelectorAll('.fac-calc')], por, puntos, true);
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
    $('#btn-guardar').disabled = !si || guardando;
    if (si) pintarEstado('Cambios sin guardar', 'sucio');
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
    for (let i = 0; i < Math.abs(filas); i++) destino = filas > 0 ? destino?.nextElementSibling : destino?.previousElementSibling;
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
      tr = tr.nextElementSibling;
    }
    recalcularTotales();
    marcarSucio(true);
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
    cuerpo.addEventListener('focusout', (e) => { if (e.target.matches('input')) formatear(e.target); });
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
    mesActual = datos.mes;
    base = datos.actualizado;
    $('#mes').replaceChildren(...datos.meses.map((m) => el('option', {
      value: m, selected: m === datos.mes ? true : null,
      text: `${P.nombreMes(m)} ${m.slice(0, 4)}`,
    })));
    pintarCabecera();
    pintarCuerpo(datos);
    marcarSucio(false);
    estadoGuardado(datos.actualizado, datos.actualizado_por);
    const url = new URL(window.location.href);
    url.searchParams.set('mes', datos.mes);
    window.history.replaceState(null, '', url);
  }

  function recogerDias() {
    const dias = [];
    for (const tr of $('#tbody').rows) {
      const dia = { fecha: tr.dataset.fecha, cuentas: {}, puntos: null };
      for (const c of cuentas) {
        const m = aCent(tr.querySelector(`input[data-cuenta="${c.clave}"][data-campo="monto"]`).value);
        const v = aEntero(tr.querySelector(`input[data-cuenta="${c.clave}"][data-campo="ventas"]`).value);
        if (m != null || v != null) dia.cuentas[c.clave] = { monto: m == null ? null : centATexto(m), ventas: v };
      }
      const pt = aCent(tr.querySelector('input[data-campo="puntos"]').value);
      if (pt != null) dia.puntos = centATexto(pt);
      if (Object.keys(dia.cuentas).length || dia.puntos != null) dias.push(dia);
    }
    return dias;
  }

  async function guardar() {
    if (!sucio || guardando) return;
    // Con Ctrl+S la celda en edición aún no pasó por el blur: se valida aquí.
    if (document.activeElement?.matches('#tbody input')) formatear(document.activeElement);
    const malo = $('#tbody input[aria-invalid="true"]');
    if (malo) {
      malo.focus();
      P.avisar('Hay una cifra que no es válida (marcada en rojo). Usa punto para los decimales.');
      return;
    }
    guardando = true;
    const boton = $('#btn-guardar');
    boton.disabled = true;
    pintarEstado('Guardando…');
    try {
      const r = await P.api(`api/facturacion/${mesActual}`, { method: 'PUT', json: { dias: recogerDias(), base } });
      base = r.actualizado;
      guardando = false;
      marcarSucio(false);
      estadoGuardado(r.actualizado, P.usuario);
      P.avisar('Facturación guardada');
    } catch (e) {
      guardando = false;
      marcarSucio(true);
      if (e.status !== 401) P.avisar(e.message);
    }
  }

  async function iniciar() {
    try {
      const yo = await P.iniciarPagina({ soloAdmin: true });
      P.usuario = yo.username;
    } catch (_) { return; }
    document.title = `Facturación · ${P.empresa}`;
    iniciarEdicion();
    $('#btn-guardar').addEventListener('click', guardar);
    $('#mes').addEventListener('change', (e) => {
      if (sucio && !window.confirm('Hay cambios sin guardar en este mes. ¿Cambiar de mes y perderlos?')) {
        e.target.value = mesActual;
        return;
      }
      cargar(e.target.value).catch((err) => P.avisar(`No se pudo cargar: ${err.message}`));
    });
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); guardar(); }
    });
    window.addEventListener('beforeunload', (e) => { if (sucio) e.preventDefault(); });
    const mes = new URLSearchParams(window.location.search).get('mes');
    try {
      await cargar(/^\d{4}-\d{2}$/.test(mes || '') ? mes : null);
    } catch (e) {
      if (e.status !== 401) P.avisar(`No se pudo cargar la facturación: ${e.message}`);
    }
  }

  iniciar();
})();
