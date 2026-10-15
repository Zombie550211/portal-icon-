/* Gráficas 3D del inicio (WebGL con Three.js, servido desde vendor/).
   Pensadas primero para el móvil:
   - se cargan solo cuando la gráfica está por entrar en pantalla (import dinámico desde inicio.js);
   - renderizan bajo demanda (nada de bucles continuos) y se pausan fuera de pantalla;
   - tocar selecciona; arrastrar en horizontal gira la dona; el gesto vertical sigue
     desplazando la página (touch-action: pan-y).
   Si no hay WebGL, crearDona/crearAnillo devuelven null y se queda la versión 2D. */
import * as THREE from '../vendor/three-0.170.0.module.min.js';

const MOVIMIENTO_REDUCIDO = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const easeOut = (t) => 1 - (1 - t) ** 3;

/** Base común: renderer, cámara, luces, tamaño, pausa fuera de pantalla y render bajo demanda. */
function crearBase(contenedor, { camara, sombras = true }) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  } catch (_) {
    return null; // sin WebGL
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  if (sombras) {
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  }
  const canvas = renderer.domElement;
  canvas.className = 'lienzo-3d';
  canvas.style.touchAction = 'pan-y';

  const escena = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(camara.fov, 1, 0.1, 60);
  escena.add(new THREE.HemisphereLight(0xffffff, 0xdfe3f0, 1.1));
  const sol = new THREE.DirectionalLight(0xffffff, 2.1);
  sol.position.set(3.5, 7, 4.5);
  if (sombras) {
    sol.castShadow = true;
    sol.shadow.mapSize.set(1024, 1024);
    sol.shadow.radius = 6;
    Object.assign(sol.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 1, far: 20 });
  }
  escena.add(sol);
  const relleno = new THREE.DirectionalLight(0xc7d2fe, 0.6);
  relleno.position.set(-4, 2, -3);
  escena.add(relleno);

  let pedido = false;
  let visible = true;
  const animaciones = new Set();
  function pintar() {
    if (pedido || !visible) return;
    pedido = true;
    requestAnimationFrame((t) => {
      pedido = false;
      for (const a of animaciones) if (a(t) === false) animaciones.delete(a);
      renderer.render(escena, cam);
      if (animaciones.size) pintar();
    });
  }
  function animar(fn) { animaciones.add(fn); pintar(); }

  function ajustar() {
    const w = contenedor.clientWidth;
    const h = contenedor.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    cam.aspect = w / h;
    camara.encuadrar(cam);
    cam.updateProjectionMatrix();
    pintar();
  }
  const ro = new ResizeObserver(ajustar);
  ro.observe(contenedor);
  const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) pintar(); });
  io.observe(contenedor);
  contenedor.append(canvas);
  ajustar();

  function destruir() {
    ro.disconnect();
    io.disconnect();
    animaciones.clear();
    escena.traverse((o) => {
      o.geometry?.dispose();
      (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m?.dispose());
    });
    renderer.dispose();
    canvas.remove();
  }
  return { renderer, escena, cam, canvas, pintar, animar, destruir };
}

/** Sector de anillo extruido (una porción de la dona). Ángulos en sentido horario desde las 12. */
function geometriaSector(desde, hasta, rExt, rInt, alto) {
  const a0 = Math.PI / 2 - desde;
  const a1 = Math.PI / 2 - hasta;
  const forma = new THREE.Shape();
  forma.absarc(0, 0, rExt, a0, a1, true);
  forma.lineTo(Math.cos(a1) * rInt, Math.sin(a1) * rInt);
  forma.absarc(0, 0, rInt, a1, a0, false);
  forma.closePath();
  const pasos = Math.max(10, Math.ceil(((hasta - desde) / (Math.PI * 2)) * 96));
  const g = new THREE.ExtrudeGeometry(forma, {
    depth: alto, curveSegments: pasos, bevelEnabled: true, bevelThickness: 0.06, bevelSize: 0.045, bevelSegments: 4,
  });
  g.rotateX(-Math.PI / 2); // la extrusión pasa a ser la altura (eje Y)
  return g;
}

/**
 * Dona 3D. segmentos: [{nombre, valor, color, texto}]
 * opciones.alSeleccionar(segmento|null) — toque o clic; opciones.alPasar(segmento|null, x, y) — ratón.
 */
export function crearDona(contenedor, segmentos, opciones = {}) {
  const R = 2;
  const r = 1.22;
  const ALTO = 0.5;
  const base = crearBase(contenedor, {
    camara: {
      fov: 30,
      encuadrar(cam) {
        // En pantallas estrechas (móvil) la cámara se aleja para que quepa entera.
        const d = cam.aspect < 1.2 ? 9.6 / Math.max(cam.aspect, 0.75) : 8.2;
        cam.position.set(0, d * 0.66, d * 0.75);
        cam.lookAt(0, -0.55, 0); // la dona queda arriba y deja sitio a la etiqueta de abajo
      },
    },
  });
  if (!base) return null;
  const { escena, cam, canvas, pintar, animar } = base;

  const suelo = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), new THREE.ShadowMaterial({ opacity: 0.16 }));
  suelo.rotation.x = -Math.PI / 2;
  suelo.position.y = -0.02;
  suelo.receiveShadow = true;
  escena.add(suelo);

  const grupo = new THREE.Group();
  grupo.position.y = 0.06; // el bisel sobresale por debajo; así apoya justo en el suelo
  escena.add(grupo);
  const total = segmentos.reduce((s, x) => s + x.valor, 0) || 1;
  const hueco = segmentos.length > 1 ? 0.035 : 0;
  let acum = 0;
  const piezas = segmentos.map((seg) => {
    const ang = (seg.valor / total) * Math.PI * 2;
    const desde = acum + hueco / 2;
    const hasta = Math.max(acum + ang - hueco / 2, desde + 0.01);
    acum += ang;
    const medio = (desde + hasta) / 2;
    const malla = new THREE.Mesh(geometriaSector(desde, hasta, R, r, ALTO), new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(seg.color), roughness: 0.32, metalness: 0.05, clearcoat: 0.7, clearcoatRoughness: 0.22,
    }));
    malla.castShadow = true;
    malla.receiveShadow = true;
    // Dirección hacia fuera del segmento, para separarlo al seleccionarlo.
    malla.userData = { seg, dir: new THREE.Vector3(Math.sin(medio), 0, -Math.cos(medio)), salida: 0 };
    grupo.add(malla);
    return malla;
  });

  // Entrada: crece desde el suelo y gira un poco.
  const inicio = performance.now();
  if (!MOVIMIENTO_REDUCIDO) {
    grupo.scale.y = 0.01;
    grupo.rotation.y = -0.8;
    animar((t) => {
      const k = easeOut(Math.min(1, (t - inicio) / 950));
      grupo.scale.y = 0.01 + 0.99 * k;
      grupo.rotation.y = -0.8 * (1 - k);
      return k < 1;
    });
  } else {
    pintar();
  }

  // Selección con animación de salida del segmento.
  let elegido = null;
  function seleccionar(malla) {
    if (malla === elegido) malla = null;
    elegido = malla;
    animar(() => {
      let moviendo = false;
      for (const p of piezas) {
        const meta = p === elegido ? 1 : 0;
        p.userData.salida += (meta - p.userData.salida) * (MOVIMIENTO_REDUCIDO ? 1 : 0.2);
        if (Math.abs(meta - p.userData.salida) > 0.002) moviendo = true; else p.userData.salida = meta;
        const s = p.userData.salida;
        p.position.copy(p.userData.dir).multiplyScalar(0.22 * s);
        p.position.y = 0.16 * s;
        p.material.emissive.set(p.material.color).multiplyScalar(0.12 * s);
      }
      return moviendo;
    });
    opciones.alSeleccionar?.(elegido ? elegido.userData.seg : null);
  }

  const rayo = new THREE.Raycaster();
  const puntero = new THREE.Vector2();
  function tocado(e) {
    const b = canvas.getBoundingClientRect();
    puntero.set(((e.clientX - b.left) / b.width) * 2 - 1, -((e.clientY - b.top) / b.height) * 2 + 1);
    rayo.setFromCamera(puntero, cam);
    return rayo.intersectObjects(piezas, false)[0]?.object || null;
  }

  // Arrastre horizontal = girar; toque corto = seleccionar.
  let arrastre = null;
  canvas.addEventListener('pointerdown', (e) => {
    arrastre = { x: e.clientX, y: e.clientY, rot: grupo.rotation.y, girando: false, id: e.pointerId };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (arrastre && arrastre.id === e.pointerId) {
      const dx = e.clientX - arrastre.x;
      const dy = e.clientY - arrastre.y;
      if (!arrastre.girando && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) {
        arrastre.girando = true;
        canvas.setPointerCapture(e.pointerId);
      }
      if (arrastre.girando) { grupo.rotation.y = arrastre.rot + dx * 0.012; pintar(); }
      return;
    }
    if (e.pointerType === 'mouse') {
      const m = tocado(e);
      canvas.style.cursor = m ? 'pointer' : 'grab';
      opciones.alPasar?.(m ? m.userData.seg : null, e.clientX, e.clientY);
    }
  });
  const soltar = (e) => {
    if (arrastre && !arrastre.girando && e.type === 'pointerup') seleccionar(tocado(e));
    arrastre = null;
  };
  canvas.addEventListener('pointerup', soltar);
  canvas.addEventListener('pointercancel', soltar);
  canvas.addEventListener('pointerleave', () => opciones.alPasar?.(null));

  return {
    destruir: base.destruir,
    /** Seleccionar desde fuera (p. ej. al tocar la leyenda). */
    elegir(nombre) { seleccionar(piezas.find((p) => p.userData.seg.nombre === nombre) || null); },
  };
}

/** Anillo 3D de avance (0-100). El avance crece al aparecer. */
export function crearAnillo(contenedor, porcentaje) {
  const R = 1.5;
  const TUBO = 0.27;
  const base = crearBase(contenedor, {
    sombras: false,
    camara: {
      fov: 30,
      encuadrar(cam) {
        const d = cam.aspect < 1 ? 7.6 / Math.max(cam.aspect, 0.7) : 7.6;
        cam.position.set(0, -d * 0.18, d);
        cam.lookAt(0, 0, 0);
      },
    },
  });
  if (!base) return null;
  const { escena, animar, pintar } = base;

  const grupo = new THREE.Group();
  grupo.rotation.x = -0.5; // inclinado hacia atrás: se ve el volumen
  escena.add(grupo);

  grupo.add(new THREE.Mesh(new THREE.TorusGeometry(R, TUBO * 0.92, 32, 160),
    new THREE.MeshPhysicalMaterial({ color: 0xd3f5de, emissive: 0x8fd9a8, emissiveIntensity: 0.25, roughness: 0.4, clearcoat: 0.4 })));

  // El avance va en un subgrupo girado para empezar a las 12 e ir en sentido horario.
  const sentido = new THREE.Group();
  sentido.rotation.y = Math.PI;
  grupo.add(sentido);
  const material = new THREE.MeshPhysicalMaterial({
    color: 0x16a34a, roughness: 0.28, metalness: 0.08, clearcoat: 0.8, clearcoatRoughness: 0.2, emissive: 0x052e14,
  });
  const avance = new THREE.Mesh(new THREE.BufferGeometry(), material);
  avance.rotation.z = Math.PI / 2;
  sentido.add(avance);
  const tapa = new THREE.SphereGeometry(TUBO, 32, 16);
  const tapaIni = new THREE.Mesh(tapa, material);
  const tapaFin = new THREE.Mesh(tapa, material);
  avance.add(tapaIni, tapaFin);
  tapaIni.position.set(R, 0, 0);

  function dibujar(frac) {
    const arco = Math.max(0.0001, frac * Math.PI * 2);
    avance.geometry.dispose();
    avance.geometry = new THREE.TorusGeometry(R, TUBO, 32, Math.max(8, Math.round(160 * frac)), arco);
    tapaFin.position.set(R * Math.cos(arco), R * Math.sin(arco), 0);
    const hay = frac > 0.001;
    avance.visible = hay;
  }

  const meta = Math.max(0, Math.min(100, porcentaje)) / 100;
  if (MOVIMIENTO_REDUCIDO || meta === 0) {
    dibujar(meta);
    pintar();
  } else {
    const inicio = performance.now();
    animar((t) => {
      const k = easeOut(Math.min(1, (t - inicio) / 1100));
      dibujar(meta * k);
      return k < 1;
    });
  }
  return { destruir: base.destruir };
}
