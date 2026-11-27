"""API de recibos de Google Ads: escanear, registrar, consultar, exportar y conciliar.

Los PDF se guardan en config.RECIBOS_DIR con un nombre uuid4 (nunca en una carpeta
estática) y solo se sirven por esta API, después de comprobar la sesión.
"""
from __future__ import annotations

import asyncio
import csv
import hashlib
import io
import json
import os
import re
import unicodedata
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel
from sqlalchemy import bindparam, text
from sqlalchemy.exc import IntegrityError

from app import auditoria, config, db
from app.cuentas import CUENTAS, POR_CLAVE
from app.recibos_escaner import escanear
from app.seguridad import requiere_sesion

router = APIRouter(prefix="/api/recibos-google", tags=["recibos"])
con_sesion = requiere_sesion("admin", "usuario")
solo_admin = requiere_sesion("admin")

BILLING_RE = re.compile(r"\d{4}-\d{4}-\d{4}")
RUTA_RE = re.compile(r"[0-9a-f]{32}\.pdf")
MAX_CENTAVOS = 2_000_000_000  # cabe en INT con margen (20 millones)


# ---------- utilidades ----------
def nombre_seguro(nombre: str | None) -> str:
    """Nombre original saneado para mostrar y descargar: sin rutas, controles ni comillas."""
    base = unicodedata.normalize("NFC", Path(str(nombre or "")).name.replace("\\", "/").split("/")[-1])
    base = re.sub(r"[^\w.\- ()]", "_", base).strip(" ._") or "recibo"
    if base.lower().endswith(".pdf"):
        base = base[:-4]
    return base[:150] + ".pdf"


def texto_corto(valor, maximo: int) -> str | None:
    s = re.sub(r"[\x00-\x1f\x7f]", "", str(valor or "")).strip()
    return s[:maximo] or None


def a_centavos(valor) -> int:
    """'1234.56' (punto decimal, como manda el input number) → 123456. Sin float."""
    if isinstance(valor, bool) or valor is None:
        raise ValueError
    s = str(valor).strip()
    if not re.fullmatch(r"\d{1,9}(?:\.\d{1,2})?", s):
        raise ValueError
    centavos = int(Decimal(s) * 100)
    if not 0 < centavos <= MAX_CENTAVOS:
        raise ValueError
    return centavos


def fecha_iso(valor, campo: str) -> date | None:
    if valor in (None, ""):
        return None
    try:
        return date.fromisoformat(str(valor))
    except ValueError:
        raise HTTPException(422, f"{campo}: usa el formato AAAA-MM-DD")


def hoy() -> date:
    return datetime.now(config.ZONA).date()


async def leer_pdf(archivo: UploadFile) -> tuple[str, bytes]:
    nombre = nombre_seguro(archivo.filename)
    contenido = await archivo.read(config.MAX_PDF_BYTES + 1)
    if len(contenido) > config.MAX_PDF_BYTES:
        raise HTTPException(413, f"{nombre} pasa de 10 MB")
    # Solo cuenta el contenido: la extensión y el content-type los decide el cliente.
    if not contenido.startswith(b"%PDF-"):
        raise HTTPException(415, f"{nombre} no es un PDF")
    return nombre, contenido


def _filtros(desde: str | None, hasta: str | None, cuenta: str | None, q: str | None):
    where, params = [], {}
    if d := fecha_iso(desde, "desde"):
        where.append("fecha_pago >= :desde"); params["desde"] = d
    if h := fecha_iso(hasta, "hasta"):
        where.append("fecha_pago <= :hasta"); params["hasta"] = h
    if cuenta:
        where.append("cuenta = :cuenta"); params["cuenta"] = cuenta
    # Billing ID con o sin guiones: se comparan solo los dígitos.
    if q and (digitos := re.sub(r"\D", "", q)):
        where.append("REPLACE(billing_id, '-', '') LIKE :q"); params["q"] = f"%{digitos}%"
    # Orden de las cuentas = orden de la tupla CUENTAS; las desconocidas al final.
    claves = {f"c{i}": c.clave for i, c in enumerate(CUENTAS)}
    params.update(claves)
    field = "FIELD(cuenta, " + ", ".join(f":{k}" for k in claves) + ")"
    sql = ("SELECT id, fecha_pago, cuenta, monto_centavos, billing_id, metodo_pago,"
           " archivo_nombre, subido_por, creado, conciliado, conciliado_por, conciliado_en"
           " FROM recibos_google"
           + (" WHERE " + " AND ".join(where) if where else "")
           + f" ORDER BY fecha_pago DESC, {field} = 0, {field}, id")
    return sql, params


def _fila(f) -> dict:
    return {
        "id": f["id"], "fecha_pago": f["fecha_pago"].isoformat(), "cuenta": f["cuenta"],
        "monto_centavos": f["monto_centavos"], "billing_id": f["billing_id"],
        "metodo_pago": f["metodo_pago"], "archivo_nombre": f["archivo_nombre"],
        "subido_por": f["subido_por"], "creado": f["creado"].isoformat() + "Z",
        "conciliado": bool(f["conciliado"]), "conciliado_por": f["conciliado_por"],
        "conciliado_en": f["conciliado_en"].isoformat() + "Z" if f["conciliado_en"] else None,
    }


async def _buscar(desde, hasta, cuenta, q, limite: int | None = None) -> list[dict]:
    sql, params = _filtros(desde, hasta, cuenta, q)
    if limite:
        sql += " LIMIT :limite"
        params["limite"] = limite
    async with db.engine.connect() as con:
        return [_fila(f) for f in (await con.execute(text(sql), params)).mappings()]


# ---------- endpoints ----------
@router.get("/cuentas")
async def cuentas(_: dict = Depends(con_sesion)):
    return [c._asdict() for c in CUENTAS]


@router.get("/resumen")
async def resumen(_: dict = Depends(con_sesion)):
    h = hoy()
    inicio = h.replace(day=1)
    siguiente = (inicio.replace(year=inicio.year + 1, month=1) if inicio.month == 12
                 else inicio.replace(month=inicio.month + 1))
    async with db.engine.connect() as con:
        f = (await con.execute(text(
            "SELECT"
            " COALESCE(SUM(CASE WHEN fecha_pago >= :i AND fecha_pago < :s THEN monto_centavos END), 0) AS total_mes,"
            " SUM(fecha_pago >= :i AND fecha_pago < :s) AS recibos_mes,"
            " COUNT(*) AS recibos, MAX(fecha_pago) AS ultimo FROM recibos_google"),
            {"i": inicio, "s": siguiente})).mappings().one()
    return {"mes": inicio.strftime("%Y-%m"), "hoy": h.isoformat(),
            "total_mes_centavos": int(f["total_mes"]), "recibos_mes": int(f["recibos_mes"] or 0),
            "recibos": int(f["recibos"]), "ultimo_pago": f["ultimo"].isoformat() if f["ultimo"] else None}


def _rango_mes(mes: str | None) -> tuple[date, date]:
    """'2026-10' → (2026-10-01, 2026-11-01). Sin mes: el mes en curso."""
    if mes:
        if not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", mes):
            raise HTTPException(422, "mes: usa el formato AAAA-MM")
        inicio = date(int(mes[:4]), int(mes[5:]), 1)
    else:
        inicio = hoy().replace(day=1)
    siguiente = (inicio.replace(year=inicio.year + 1, month=1) if inicio.month == 12
                 else inicio.replace(month=inicio.month + 1))
    return inicio, siguiente


def _sumar_meses(inicio: date, n: int) -> date:
    m = inicio.year * 12 + inicio.month - 1 + n
    return date(m // 12, m % 12 + 1, 1)


@router.get("/panel")
async def panel(mes: str | None = Query(None, max_length=7), _: dict = Depends(con_sesion)):
    """Todo lo que necesita la página de inicio para un mes, en una sola llamada.

    La inversión, las ventas y los puntos salen de la tabla de facturación (lo que se anota
    a mano cada día); la conciliación y la revisión de datos, de los recibos PDF."""
    from app.routers.facturacion import dias_mes  # aquí para evitar el import circular


    inicio, siguiente = _rango_mes(mes)
    anterior = _sumar_meses(inicio, -1)
    rango = {"i": inicio, "s": siguiente}
    async with db.engine.connect() as con:
        dias = await dias_mes(con, inicio, siguiente)
        dias_ant = await dias_mes(con, anterior, inicio)
        t = (await con.execute(text(
            "SELECT COALESCE(SUM(monto_centavos), 0) AS total, COUNT(*) AS recibos,"
            " COALESCE(SUM(CASE WHEN conciliado = 1 THEN monto_centavos END), 0) AS conc_total,"
            " COALESCE(SUM(conciliado = 1), 0) AS conc_recibos,"
            " COALESCE(SUM(billing_id IS NULL), 0) AS sin_billing,"
            " COALESCE(SUM(metodo_pago IS NULL), 0) AS sin_metodo"
            " FROM recibos_google WHERE fecha_pago >= :i AND fecha_pago < :s"), rango)).mappings().one()
        # Ventas e inversión de los 12 meses que terminan en el mes elegido (para la gráfica).
        desde = _sumar_meses(inicio, -11)
        todos = await dias_mes(con, desde, siguiente)
        meses = [f"{int(f[0]):04d}-{int(f[1]):02d}" for f in await con.execute(text(
            "SELECT DISTINCT YEAR(fecha), MONTH(fecha) FROM facturacion_cuentas"
            " UNION SELECT DISTINCT YEAR(fecha), MONTH(fecha) FROM facturacion_puntos"
            " UNION SELECT DISTINCT YEAR(fecha_pago), MONTH(fecha_pago) FROM recibos_google"))]
        actualizado = (await con.execute(text(
            "SELECT MAX(a) FROM (SELECT MAX(actualizado) AS a FROM facturacion_cuentas"
            " UNION ALL SELECT MAX(actualizado) FROM facturacion_puntos"
            " UNION ALL SELECT MAX(creado) FROM recibos_google) t"))).scalar()

    ventas_mensuales = []
    for i in range(12):
        m = _sumar_meses(desde, i)
        del_mes = [d for f, d in todos.items() if (f.year, f.month) == (m.year, m.month)]
        ventas_mensuales.append({"mes": m.strftime("%Y-%m"), "ventas": sum(d["ventas"] for d in del_mes),
                                 "inversion_centavos": sum(d["monto_centavos"] for d in del_mes)})

    con_registros = {f: d for f, d in dias.items() if d["monto_centavos"] or d["ventas"]}
    total = sum(d["monto_centavos"] for d in dias.values())
    ventas = sum(d["ventas"] for d in dias.values())
    puntos = sum((d["puntos"] for d in dias.values()), Decimal(0))
    por_cuenta: dict[str, dict] = {}
    for d in dias.values():
        for clave, c in d["cuentas"].items():
            if c["monto_centavos"]:
                pc = por_cuenta.setdefault(clave, {"cuenta": clave, "total_centavos": 0, "dias": 0})
                pc["total_centavos"] += c["monto_centavos"]
                pc["dias"] += 1
    total_anterior = sum(d["monto_centavos"] for d in dias_ant.values())
    ultimo_dia = None
    if con_registros:
        f, d = max(con_registros.items())
        ultimo_dia = {"fecha": f.isoformat(), "total_centavos": d["monto_centavos"], "ventas": d["ventas"],
                      "cuentas": sum(1 for c in d["cuentas"].values() if c["monto_centavos"])}
    recibos, conc = int(t["recibos"]), int(t["conc_total"])
    actual = hoy().strftime("%Y-%m")
    return {
        "mes": inicio.strftime("%Y-%m"),
        # Los 12 meses del año en curso siempre están en el selector, tengan datos o no.
        "meses": sorted(set(meses) | {f"{hoy().year}-{n:02d}" for n in range(1, 13)} | {inicio.strftime("%Y-%m")},
                        reverse=True)[:48],
        "hoy": hoy().isoformat(),
        "total_centavos": total, "recibos": recibos, "recibos_total_centavos": int(t["total"]),
        "ventas": ventas, "dias_con_registros": len(con_registros),
        "costo_por_venta_centavos": round(total / ventas) if ventas else 0,
        "puntos": f"{puntos:.2f}",
        "cpa_puntos_centavos": round(total / puntos) if puntos else 0,
        "total_mes_anterior_centavos": total_anterior,
        "primer_pago": min(con_registros).isoformat() if con_registros else None,
        "ultimo_pago": max(con_registros).isoformat() if con_registros else None,
        "conciliacion": {
            "conciliado_centavos": conc, "conciliado_recibos": int(t["conc_recibos"]),
            "pendiente_centavos": int(t["total"]) - conc,
            "pendiente_recibos": recibos - int(t["conc_recibos"]),
        },
        "por_cuenta": sorted(por_cuenta.values(), key=lambda c: -c["total_centavos"]),
        "por_dia": [{"fecha": f.isoformat(), "total_centavos": d["monto_centavos"]} for f, d in dias.items()],
        "mes_anterior": anterior.strftime("%Y-%m"),
        "por_dia_anterior": [{"fecha": f.isoformat(), "total_centavos": d["monto_centavos"]}
                             for f, d in dias_ant.items()],
        "ultimo_dia": ultimo_dia,
        "ventas_mensuales": ventas_mensuales,
        "revision": {"sin_billing": int(t["sin_billing"]), "sin_metodo": int(t["sin_metodo"])},
        "actualizado": actualizado.isoformat() + "Z" if actualizado else None,
    }


@router.get("")
async def historial(desde: str | None = None, hasta: str | None = None,
                    cuenta: str | None = Query(None, max_length=40),
                    q: str | None = Query(None, max_length=40),
                    limite: int | None = Query(None, ge=1, le=1000), _: dict = Depends(con_sesion)):
    return await _buscar(desde, hasta, cuenta, q, limite)


@router.post("/escanear")
async def escanear_pdf(archivo: UploadFile = File(...), _: dict = Depends(con_sesion)):
    """Lee un PDF y devuelve lo encontrado. No guarda nada."""
    nombre, contenido = await leer_pdf(archivo)
    sha = hashlib.sha256(contenido).hexdigest()
    try:
        # El hilo no se puede matar, pero la petición no espera más de 20 s.
        datos = await asyncio.wait_for(asyncio.to_thread(escanear, contenido),
                                       timeout=config.ESCANEO_TIMEOUT_S)
    except asyncio.TimeoutError:
        raise HTTPException(422, f"{nombre}: el PDF tardó demasiado en leerse")
    except Exception:
        raise HTTPException(422, f"{nombre}: el PDF está dañado o protegido con contraseña")

    async with db.engine.connect() as con:
        datos["duplicado"] = (await con.execute(text(
            "SELECT 1 FROM recibos_google WHERE sha256 = :s"), {"s": sha})).first() is not None
        datos["cuenta_sugerida"] = None
        if datos.get("billing_id"):
            datos["cuenta_sugerida"] = (await con.execute(text(
                "SELECT cuenta FROM recibos_google WHERE billing_id = :b ORDER BY id DESC LIMIT 1"),
                {"b": datos["billing_id"]})).scalar()
    if datos["cuenta_sugerida"] not in POR_CLAVE:
        datos["cuenta_sugerida"] = None
    datos["sha256"] = sha
    datos["archivo_nombre"] = nombre
    return datos


@router.post("", status_code=201)
async def registrar(request: Request,
                    detalles: str = Form(..., max_length=200_000),
                    archivos: list[UploadFile] = File(...),
                    usuario: dict = Depends(con_sesion)):
    """Guarda 1-20 recibos revisados. Todo o nada."""
    if not 1 <= len(archivos) <= config.MAX_ARCHIVOS:
        raise HTTPException(422, f"Sube entre 1 y {config.MAX_ARCHIVOS} PDF a la vez")
    try:
        items = json.loads(detalles)
    except ValueError:
        raise HTTPException(422, "detalles no es un JSON válido")
    if not isinstance(items, list) or len(items) != len(archivos):
        raise HTTPException(422, "Cada PDF necesita sus datos, en el mismo orden")

    # 1) Leer y validar todo antes de escribir nada.
    filas, contenidos, vistos = [], [], {}
    for archivo, item in zip(archivos, items):
        nombre, contenido = await leer_pdf(archivo)
        if not isinstance(item, dict):
            raise HTTPException(422, f"{nombre}: datos inválidos")
        sha = hashlib.sha256(contenido).hexdigest()
        if sha in vistos:
            raise HTTPException(409, f"{nombre} es el mismo PDF que {vistos[sha]}")
        vistos[sha] = nombre

        cuenta = str(item.get("cuenta") or "")
        if cuenta not in POR_CLAVE:
            raise HTTPException(422, f"{nombre}: elige a qué cuenta pertenece")
        fecha = fecha_iso(item.get("fecha_pago"), f"{nombre}: fecha de pago")
        if not fecha:
            raise HTTPException(422, f"{nombre}: falta la fecha de pago")
        if not date(2000, 1, 1) <= fecha <= hoy().replace(year=hoy().year + 1):
            raise HTTPException(422, f"{nombre}: la fecha de pago no es razonable")
        try:
            centavos = a_centavos(item.get("monto"))
        except (ValueError, InvalidOperation):
            raise HTTPException(422, f"{nombre}: el monto debe ser mayor que 0, con 2 decimales como máximo")
        billing = texto_corto(item.get("billing_id"), 20)
        if billing and not BILLING_RE.fullmatch(billing):
            raise HTTPException(422, f"{nombre}: el Billing ID debe tener el formato 0000-0000-0000")

        contenidos.append(contenido)
        filas.append({"fecha_pago": fecha, "cuenta": cuenta, "monto_centavos": centavos,
                      "billing_id": billing, "metodo_pago": texto_corto(item.get("metodo_pago"), 40),
                      "archivo_nombre": nombre, "archivo_ruta": f"{uuid4().hex}.pdf", "sha256": sha,
                      "subido_por": usuario["username"], "creado": db.ahora_utc()})

    async with db.engine.connect() as con:
        ya = (await con.execute(text(
            "SELECT archivo_nombre FROM recibos_google WHERE sha256 IN :shas LIMIT 1").bindparams(
            bindparam("shas", expanding=True)), {"shas": list(vistos)})).scalar()
    if ya is not None:
        raise HTTPException(409, f"Uno de esos PDF ya estaba registrado (como {ya})")

    # 2) Escribir los archivos y, en una sola transacción, las filas.
    config.RECIBOS_DIR.mkdir(parents=True, exist_ok=True)
    escritos: list[Path] = []
    try:
        for fila, contenido in zip(filas, contenidos):
            ruta = config.RECIBOS_DIR / fila["archivo_ruta"]
            fd = os.open(ruta, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            escritos.append(ruta)
            with os.fdopen(fd, "wb") as f:
                f.write(contenido)
        async with db.engine.begin() as con:
            await con.execute(text(
                "INSERT INTO recibos_google (fecha_pago, cuenta, monto_centavos, billing_id,"
                " metodo_pago, archivo_nombre, archivo_ruta, sha256, subido_por, creado)"
                " VALUES (:fecha_pago, :cuenta, :monto_centavos, :billing_id, :metodo_pago,"
                " :archivo_nombre, :archivo_ruta, :sha256, :subido_por, :creado)"), filas)
            total = sum(f["monto_centavos"] for f in filas)
            await auditoria.registrar(request, "recibos_subidos", usuario["username"],
                                      f"{len(filas)} PDF, total {Decimal(total) / 100:.2f}", con=con)
    except IntegrityError:
        _borrar(escritos)
        raise HTTPException(409, "Uno de esos PDF ya estaba registrado")
    except BaseException:
        _borrar(escritos)
        raise
    return {"registrados": len(filas)}


def _borrar(rutas: list[Path]) -> None:
    for r in rutas:
        r.unlink(missing_ok=True)


@router.get("/exportar")
async def exportar(request: Request, desde: str | None = None, hasta: str | None = None,
                   cuenta: str | None = Query(None, max_length=40),
                   q: str | None = Query(None, max_length=40), usuario: dict = Depends(con_sesion)):
    filas = await _buscar(desde, hasta, cuenta, q)
    buf = io.StringIO()
    buf.write("﻿")  # BOM: Excel abre bien los acentos
    w = csv.writer(buf)
    w.writerow(["Fecha de pago", "Cuenta", "Billing ID", "Monto (USD)", "Método de pago",
                "Archivo PDF", "Subido por", "Conciliado", "Conciliado por"])
    for r in filas:
        cuenta_nombre = POR_CLAVE[r["cuenta"]].nombre if r["cuenta"] in POR_CLAVE else r["cuenta"]
        w.writerow([celda(v) for v in (
            r["fecha_pago"], cuenta_nombre, r["billing_id"] or "",
            f"{Decimal(r['monto_centavos']) / 100:.2f}", r["metodo_pago"] or "",
            r["archivo_nombre"], r["subido_por"], "Sí" if r["conciliado"] else "No",
            r["conciliado_por"] or "")])
    await auditoria.registrar(request, "exportacion", usuario["username"],
                              f"{len(filas)} filas · desde={desde or ''} hasta={hasta or ''}"
                              f" cuenta={cuenta or ''} q={q or ''}")
    return Response(buf.getvalue().encode("utf-8"), media_type="text/csv; charset=utf-8", headers={
        "Content-Disposition": f'attachment; filename="recibos-google-ads-{hoy().isoformat()}.csv"',
        "Cache-Control": "private, no-store"})


def celda(valor: str) -> str:
    """Evita la inyección de fórmulas: Excel ejecuta celdas que empiezan por = + - @."""
    s = str(valor)
    return "'" + s if s[:1] in ("=", "+", "-", "@", "\t", "\r") else s


@router.get("/{recibo_id}/pdf")
async def ver_pdf(recibo_id: int, descargar: bool = False, _: dict = Depends(con_sesion)):
    async with db.engine.connect() as con:
        f = (await con.execute(text(
            "SELECT archivo_nombre, archivo_ruta FROM recibos_google WHERE id = :id"),
            {"id": recibo_id})).mappings().first()
    if not f or not RUTA_RE.fullmatch(f["archivo_ruta"]):
        raise HTTPException(404, "Recibo no encontrado")
    ruta = config.RECIBOS_DIR / f["archivo_ruta"]
    if not ruta.is_file():
        raise HTTPException(404, "El PDF de este recibo no está en el servidor")
    return FileResponse(ruta, media_type="application/pdf", filename=nombre_seguro(f["archivo_nombre"]),
                        content_disposition_type="attachment" if descargar else "inline",
                        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})


class Conciliacion(BaseModel):
    conciliado: bool


@router.put("/{recibo_id}/conciliacion")
async def conciliar(recibo_id: int, datos: Conciliacion, request: Request,
                    admin: dict = Depends(solo_admin)):
    """El admin marca (o desmarca) un recibo como conciliado. Se guarda quién y cuándo."""
    async with db.engine.begin() as con:
        r = await con.execute(text(
            "UPDATE recibos_google SET conciliado = :c, conciliado_por = :por, conciliado_en = :en"
            " WHERE id = :id"),
            {"c": int(datos.conciliado), "por": admin["username"] if datos.conciliado else None,
             "en": db.ahora_utc() if datos.conciliado else None, "id": recibo_id})
        if r.rowcount == 0:
            exists = (await con.execute(text("SELECT 1 FROM recibos_google WHERE id = :id"),
                                        {"id": recibo_id})).first()
            if not exists:
                raise HTTPException(404, "Recibo no encontrado")
        await auditoria.registrar(request, "conciliacion", admin["username"],
                                  f"recibo {recibo_id}: {'conciliado' if datos.conciliado else 'sin conciliar'}",
                                  con=con)
    return {"ok": True}
