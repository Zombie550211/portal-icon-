(() => {
  'use strict';
  const P = window.Portal;
  const { $, el, icono } = P;
  const BILLING = /^\d{4}-\d{4}-\d{4}$/;
  const MAX_PDF = 20;
  const MAX_BYTES = 10 * 1024 * 1024;

  let yo = null;
  let cuentas = [];
  let porClave = new Map();
  let pendientes = [];          // tarjetas del diálogo: {archivo, estado, sha256, duplicado, nodo, ...}
  const colapsados = new Set(); // fechas de grupo cerradas

  // ---------- filtros ----------
  function mesEnCurso() {
    $('#f-desde').value = `${P.hoy.slice(0, 8)}01`;
    $('#f-hasta').value = P.hoy;
    $('#f-cuenta').value = '';
    $('#f-q').value = '';
  }

  function parametros() {
    const p = new URLSearchParams();
    if ($('#f-desde').value) p.set('desde', $('#f-desde').value);
    if ($('#f-hasta').value) p.set('hasta', $('#f-hasta').value);
    if ($('#f-cuenta').value) p.set('cuenta', $('#f-cuenta').value);
    if ($('#f-q').value.trim()) p.set('q', $('#f-q').value.trim());
    return p;
  }

  // ---------- resumen e historial ----------
  async function cargarResumen() {
    const r = await P.api('api/recibos-google/resumen');
    $('#kpi-mes-etiqueta').textContent = `Total pagado en ${P.nombreMes(r.mes)}`;
    $('#kpi-total').textContent = P.dinero(r.total_mes_centavos);
    $('#kpi-recibos').textContent = r.recibos;
    $('#kpi-ultimo').textContent = r.ultimo_pago ? P.fechaCorta(r.ultimo_pago) : '—';
  }

  let peticion = 0;
  async function cargarRecibos() {
    const n = ++peticion;
    const recibos = await P.api(`api/recibos-google?${parametros()}`);
    if (n === peticion) pintarTabla(recibos); // ignora respuestas viejas si se filtró rápido
  }

  const etiquetaCuenta = (clave) => {
    const c = porClave.get(clave);
    return P.colorCuenta(el('span', { class: 'cuenta-tag', text: c ? c.nombre : clave }), c?.color);
  };

  function celdaConciliacion(r) {
    const casilla = el('input', {
      type: 'checkbox', checked: r.conciliado, disabled: yo.rol !== 'admin',
      'aria-label': `Conciliado: recibo del ${P.fechaCorta(r.fecha_pago)} por ${P.dinero(r.monto_centavos)}`,
    });
    const nota = el('span', { class: 'tenue', text: r.conciliado ? (r.conciliado_por || '') : 'Pendiente' });
    const caja = el('label', { class: 'conc' }, casilla, nota);
    if (r.conciliado && r.conciliado_en) caja.title = `Conciliado por ${r.conciliado_por} el ${P.fechaHora(r.conciliado_en)}`;
    if (yo.rol === 'admin') {
      casilla.addEventListener('change', async () => {
        casilla.disabled = true;
        try {
          await P.api(`api/recibos-google/${r.id}/conciliacion`, { method: 'PUT', json: { conciliado: casilla.checked } });
          r.conciliado = casilla.checked;
          r.conciliado_por = casilla.checked ? yo.username : null;
          r.conciliado_en = casilla.checked ? new Date().toISOString() : null;
          caja.replaceWith(celdaConciliacion(r));
        } catch (e) {
          casilla.checked = !casilla.checked;
          P.avisar(`No se pudo guardar la conciliación: ${e.message}`);
          casilla.disabled = false;
        }
      });
    }
    return caja;
  }

  function pintarTabla(recibos) {
    const cuerpo = $('#tabla-cuerpo');
    cuerpo.replaceChildren();
    $('#vacio').hidden = recibos.length > 0;

    const grupos = new Map();
    for (const r of recibos) {
      if (!grupos.has(r.fecha_pago)) grupos.set(r.fecha_pago, []);
      grupos.get(r.fecha_pago).push(r);
    }

    for (const [fecha, filas] of grupos) {
      const abierto = !colapsados.has(fecha);
      const total = filas.reduce((s, r) => s + r.monto_centavos, 0);
      const toggle = el('button', { class: 'grupo-toggle', type: 'button', 'aria-expanded': String(abierto) },
        icono('i-chev'),
        el('span', {}, P.fechaLarga(fecha),
          el('span', { class: 'grupo-cantidad', text: ` · ${filas.length} recibo${filas.length === 1 ? '' : 's'}` })));
      const filasNodo = [];
      toggle.addEventListener('click', () => {
        const ahora = colapsados.has(fecha);
        ahora ? colapsados.delete(fecha) : colapsados.add(fecha);
        toggle.setAttribute('aria-expanded', String(ahora));
        filasNodo.forEach((tr) => { tr.hidden = !ahora; });
      });
      cuerpo.append(el('tr', { class: 'grupo' },
        el('td', { colspan: '2' }, toggle),
        el('td', { class: 'num', text: P.dinero(total) }),
        el('td', { class: 'vacia', colspan: '3' })));

      for (const r of filas) {
        const detalle = [r.metodo_pago, `Subido por ${r.subido_por} el ${P.fechaHora(r.creado)}`].filter(Boolean).join(' · ');
        const tr = el('tr', { class: 'fila', title: detalle },
          el('td', { class: 'c-cuenta' }, etiquetaCuenta(r.cuenta)),
          el('td', { class: 'c-billing', text: r.billing_id || '—' }),
          el('td', { class: 'num c-monto', text: P.dinero(r.monto_centavos) }),
          el('td', { class: 'c-archivo' }, el('span', { class: 'archivo', title: r.archivo_nombre }, icono('i-pdf'), el('span', { text: r.archivo_nombre }))),
          el('td', { class: 'c-acciones' }, el('div', { class: 'acciones' },
            el('a', { class: 'acc', href: `api/recibos-google/${r.id}/pdf`, target: '_blank', rel: 'noopener' }, icono('i-eye'), 'Ver'),
            el('span', { class: 'acc-sep' }),
            el('a', { class: 'acc', href: `api/recibos-google/${r.id}/pdf?descargar=true`, 'aria-label': `Descargar ${r.archivo_nombre}`, title: 'Descargar' }, icono('i-down')))),
          el('td', { class: 'c-conc' }, celdaConciliacion(r)));
        tr.hidden = !abierto;
        filasNodo.push(tr);
        cuerpo.append(tr);
      }
    }

    const pie = $('#historial-pie');
    pie.hidden = recibos.length === 0;
    const total = recibos.reduce((s, r) => s + r.monto_centavos, 0);
    pie.replaceChildren(
      el('span', { text: `${recibos.length} recibo${recibos.length === 1 ? '' : 's'} en el filtro` }),
      el('strong', { text: `Total ${P.dinero(total)}` }));
  }

  async function refrescar() {
    try {
      await Promise.all([cargarResumen(), cargarRecibos()]);
    } catch (e) {
      if (e.status !== 401) P.avisar(`No se pudieron cargar los recibos: ${e.message}`);
    }
  }

  // ---------- subida: escaneo y revisión ----------
  const CAMPOS = [
    // [clave, etiqueta, atributos del input]
    ['fecha_pago', 'Fecha de pago', { type: 'date', required: true }],
    ['monto', 'Monto (USD)', { required: true, inputmode: 'decimal', placeholder: '0.00', maxlength: '13', autocomplete: 'off' }],
    ['billing_id', 'Billing ID', { maxlength: '14', placeholder: '0000-0000-0000', inputmode: 'numeric', autocomplete: 'off' }],
    ['metodo_pago', 'Método de pago', { maxlength: '40', placeholder: 'Mastercard •••• 0000', autocomplete: 'off' }],
  ];

  function abrirDialogo(archivos) {
    const lista = [...archivos];
    const pdfs = lista.filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
    if (!pdfs.length) { P.avisar('Solo se aceptan archivos PDF.'); return; }
    if (pdfs.length < lista.length) P.avisar(`${lista.length - pdfs.length} archivo(s) ignorado(s): no son PDF.`);
    if (pdfs.length > MAX_PDF) { P.avisar(`Máximo ${MAX_PDF} PDF por subida.`); return; }

    pendientes = pdfs.map((archivo) => ({ archivo, estado: 'leyendo' }));
    $('#modal-error').hidden = true;
    $('#modal-lista').replaceChildren(...pendientes.map(tarjeta));
    actualizarPie();
    $('#modal-subida').showModal();
    pendientes.forEach(escanearItem);
  }

  function tarjeta(item, i) {
    const sel = el('select', { id: `m-${i}-cuenta`, required: true }, el('option', { value: '', text: '¿A qué cuenta pertenece?' }));
    for (const c of cuentas) sel.append(el('option', { value: c.clave, text: c.id_google ? `${c.nombre} · ${c.id_google}` : c.nombre }));

    const quitar = el('button', { type: 'button', class: 'btn-icono', 'aria-label': `Quitar ${item.archivo.name}`, title: 'Quitar' }, icono('i-trash'));
    quitar.addEventListener('click', () => quitarItem(item));

    item.nodo = el('div', { class: 'item' },
      el('div', { class: 'item-nombre' }, icono('i-pdf'),
        el('span', { class: 'nombre', text: item.archivo.name, title: item.archivo.name }),
        el('span', { class: 'tenue', text: `${Math.max(1, Math.round(item.archivo.size / 1024))} KB` }), quitar),
      el('div', { class: 'campo campo-cuenta' }, el('label', { for: sel.id, text: 'Cuenta' }),
        el('div', { class: 'select' }, sel, icono('i-chev'))),
      el('div', { class: 'estado leyendo', role: 'status' }, icono('i-scan'), el('span', { text: 'Escaneando el PDF…' })),
      ...CAMPOS.map(([clave, etiqueta, attrs]) => {
        const id = `m-${i}-${clave}`;
        return el('div', { class: 'campo' }, el('label', { for: id, text: etiqueta }), el('input', { id, 'data-clave': clave, ...attrs }));
      }));
    item.select = sel;
    item.input = (clave) => item.nodo.querySelector(`[data-clave="${clave}"]`);
    return item.nodo;
  }

  function ponerEstado(item, clase, ico, texto) {
    const estado = item.nodo.querySelector('.estado');
    estado.className = `estado ${clase}`;
    estado.replaceChildren(icono(ico), el('span', { text: texto }));
  }

  async function escanearItem(item) {
    if (item.archivo.size > MAX_BYTES) {
      item.estado = 'error';
      ponerEstado(item, 'error', 'i-alert', 'Este PDF pasa de 10 MB. Quítalo de la lista.');
      return validar();
    }
    const fd = new FormData();
    fd.append('archivo', item.archivo, item.archivo.name);
    try {
      const d = await P.api('api/recibos-google/escanear', { method: 'POST', body: fd });
      if (!pendientes.includes(item)) return; // lo quitaron mientras se escaneaba
      item.sha256 = d.sha256;
      item.duplicado = d.duplicado;
      const valores = {
        fecha_pago: d.fecha_pago, billing_id: d.billing_id, metodo_pago: d.metodo_pago,
        monto: d.monto_centavos ? P.centavosATexto(d.monto_centavos) : null,
      };
      for (const [clave] of CAMPOS) {
        const input = item.input(clave);
        if (valores[clave] && !input.value) {
          input.value = valores[clave];
          input.classList.add('leido');
        }
      }
      if (d.cuenta_sugerida && !item.select.value) item.select.value = d.cuenta_sugerida;
      item.estado = 'listo';
      item.faltan = CAMPOS.filter(([c]) => !valores[c]).map(([, e]) => e);
      item.conTexto = d.con_texto;
      item.paginas = d.paginas;
      item.sugerida = Boolean(d.cuenta_sugerida);
    } catch (e) {
      if (!pendientes.includes(item)) return;
      if (e.status === 401) return;
      // 415/413: no es un PDF válido → no se puede guardar. Si no, se completa a mano.
      item.estado = [413, 415].includes(e.status) ? 'error' : 'listo';
      item.errorEscaneo = e.message;
    }
    validar();
  }

  function quitarItem(item) {
    pendientes = pendientes.filter((p) => p !== item);
    item.nodo.remove();
    if (!pendientes.length) { $('#modal-subida').close(); return; }
    validar();
  }

  /** Revisa cada tarjeta, pinta su estado y activa Guardar solo si todo es válido. */
  function validar() {
    const vistos = new Map();
    for (const item of pendientes) {
      if (item.estado === 'leyendo' || !item.nodo) continue;
      const repetido = item.sha256 && vistos.has(item.sha256);
      if (item.sha256 && !repetido) vistos.set(item.sha256, item);

      const errores = [];
      if (!item.select.value) errores.push('la cuenta');
      if (!item.input('fecha_pago').value) errores.push('la fecha');
      if (P.aCentavos(item.input('monto').value) === null) errores.push('un monto válido (mayor que 0, máx. 2 decimales)');
      const billing = item.input('billing_id').value.trim();
      if (billing && !BILLING.test(billing)) errores.push('un Billing ID con formato 0000-0000-0000');

      item.select.setAttribute('aria-invalid', String(!item.select.value));
      item.input('monto').setAttribute('aria-invalid', String(Boolean(item.input('monto').value) && P.aCentavos(item.input('monto').value) === null));
      item.input('billing_id').setAttribute('aria-invalid', String(Boolean(billing) && !BILLING.test(billing)));

      const bloqueante = item.estado === 'error' || item.duplicado || repetido;
      item.valido = !bloqueante && errores.length === 0;
      item.nodo.classList.toggle('con-error', Boolean(bloqueante));
      item.nodo.classList.toggle('incompleto', !bloqueante && errores.length > 0);

      if (item.estado === 'error') {
        ponerEstado(item, 'error', 'i-alert', item.errorEscaneo || 'Este archivo no se puede subir. Quítalo de la lista.');
      } else if (item.duplicado) {
        ponerEstado(item, 'error', 'i-alert', 'Este PDF ya está registrado. Quítalo de la lista.');
      } else if (repetido) {
        ponerEstado(item, 'error', 'i-alert', `Es el mismo PDF que «${vistos.get(item.sha256).archivo.name}». Quita uno.`);
      } else if (errores.length) {
        const motivo = item.errorEscaneo ? `No se pudo leer el PDF (${item.errorEscaneo}). `
          : item.conTexto === false ? 'El PDF es una imagen sin texto. ' : '';
        ponerEstado(item, 'advertencia', 'i-alert', `${motivo}Falta ${errores.join(', ')}.`);
      } else if (item.faltan?.length) {
        ponerEstado(item, 'ok', 'i-check', `Completado a mano: ${item.faltan.join(', ')}. Revísalo antes de guardar.`);
      } else {
        const sug = item.sugerida ? ' Cuenta sugerida por el Billing ID.' : '';
        ponerEstado(item, 'ok', 'i-check', `Datos leídos de ${item.paginas} página${item.paginas === 1 ? '' : 's'}. Revísalos antes de guardar.${sug}`);
      }
    }
    actualizarPie();
  }

  function actualizarPie() {
    const total = pendientes.reduce((s, p) => s + (p.nodo ? (P.aCentavos(p.input('monto').value) || 0) : 0), 0);
    const leyendo = pendientes.filter((p) => p.estado === 'leyendo').length;
    const invalidos = pendientes.filter((p) => p.estado !== 'leyendo' && !p.valido).length;
    $('#modal-total').textContent = leyendo
      ? `Escaneando ${leyendo} de ${pendientes.length} PDF…`
      : `${pendientes.length} PDF · Total ${P.dinero(total)}${invalidos ? ` · ${invalidos} por revisar` : ''}`;
    $('#modal-guardar').disabled = leyendo > 0 || invalidos > 0 || pendientes.length === 0;
  }

  async function guardar(ev) {
    ev.preventDefault();
    validar();
    const btn = $('#modal-guardar');
    if (btn.disabled) return;
    const fd = new FormData();
    fd.append('detalles', JSON.stringify(pendientes.map((p) => {
      const valor = (c) => p.input(c).value.trim();
      return {
        cuenta: p.select.value,
        fecha_pago: valor('fecha_pago'),
        monto: P.centavosATexto(P.aCentavos(valor('monto'))),
        billing_id: valor('billing_id'),
        metodo_pago: valor('metodo_pago'),
      };
    })));
    pendientes.forEach((p) => fd.append('archivos', p.archivo, p.archivo.name));

    btn.disabled = true;
    btn.textContent = 'Guardando…';
    try {
      const r = await P.api('api/recibos-google', { method: 'POST', body: fd });
      pendientes = [];
      $('#modal-subida').close();
      P.avisar(`${r.registrados} recibo(s) registrado(s).`);
      await refrescar();
    } catch (e) {
      const err = $('#modal-error');
      err.textContent = `No se guardó ninguno: ${e.message}`;
      err.hidden = false;
    } finally {
      btn.textContent = 'Guardar recibos';
      actualizarPie();
    }
  }

  // ---------- eventos ----------
  function iniciarEventos() {
    const input = $('#input-pdf');
    $('#btn-subir').addEventListener('click', () => input.click());
    input.addEventListener('change', () => { if (input.files.length) abrirDialogo(input.files); input.value = ''; });

    // También se puede soltar los PDF en cualquier parte de la página.
    document.addEventListener('dragover', (e) => e.preventDefault());
    document.addEventListener('drop', (e) => {
      e.preventDefault();
      if (!$('#modal-subida').open && e.dataTransfer?.files.length) abrirDialogo(e.dataTransfer.files);
    });

    // Los filtros se aplican solos; el Billing ID espera a que se deje de escribir.
    const aplicar = () => cargarRecibos().catch((err) => P.avisar(err.message));
    ['#f-desde', '#f-hasta', '#f-cuenta'].forEach((s) => $(s).addEventListener('change', aplicar));
    let espera;
    $('#f-q').addEventListener('input', () => { clearTimeout(espera); espera = setTimeout(aplicar, 350); });
    $('#filtros').addEventListener('submit', (e) => { e.preventDefault(); aplicar(); });
    $('#btn-limpiar').addEventListener('click', () => { mesEnCurso(); aplicar(); });

    $('#btn-exportar').addEventListener('click', () => { window.location.href = `api/recibos-google/exportar?${parametros()}`; });

    $('#form-subida').addEventListener('submit', guardar);
    $('#modal-lista').addEventListener('input', (e) => { e.target.classList.remove('leido'); validar(); });
    $('#modal-lista').addEventListener('change', validar);
    const cerrar = () => { pendientes = []; $('#modal-subida').close(); };
    $('#modal-cerrar').addEventListener('click', cerrar);
    $('#modal-cancelar').addEventListener('click', cerrar);
    $('#modal-subida').addEventListener('cancel', () => { pendientes = []; });
  }

  async function iniciar() {
    try {
      yo = await P.iniciarPagina();
      cuentas = await P.api('api/recibos-google/cuentas');
    } catch (_) { return; }
    document.title = `Recibos de Google Ads · ${yo.empresa}`;
    porClave = new Map(cuentas.map((c) => [c.clave, c]));
    for (const c of cuentas) $('#f-cuenta').append(el('option', { value: c.clave, text: c.nombre }));
    mesEnCurso();
    // Filtros que llegan en la URL (enlaces del inicio): ?desde&hasta&cuenta&q&subir=1
    const url = new URLSearchParams(window.location.search);
    const iso = /^\d{4}-\d{2}-\d{2}$/;
    if (iso.test(url.get('desde') || '')) $('#f-desde').value = url.get('desde');
    if (iso.test(url.get('hasta') || '')) $('#f-hasta').value = url.get('hasta');
    if (porClave.has(url.get('cuenta'))) $('#f-cuenta').value = url.get('cuenta');
    if (url.get('q')) $('#f-q').value = url.get('q').slice(0, 20);
    iniciarEventos();
    if (url.get('subir') === '1') {
      // El selector de archivos solo se abre con un clic; se resalta el botón.
      $('#btn-subir').focus();
      $('#btn-subir').classList.add('resaltado');
    }
    await refrescar();
  }

  iniciar();
})();
