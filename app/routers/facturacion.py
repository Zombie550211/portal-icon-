"""Facturación: la tabla diaria que se anota a mano (monto y ventas por cuenta, y puntos).

Es la misma tabla que la del CRM, pero con una columna por cuenta de CUENTAS. Solo se
guardan los datos escritos; el valor por venta, los totales y el CPA los calcula el
frontend. El mes se guarda entero en una transacción: lo que no viene en el PUT se borra.
"""
from __future__ import annotations

import re
from datetime import date
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import text

from app import auditoria, db
from app.cuentas import CUENTAS, POR_CLAVE
from app.routers.recibos import MAX_CENTAVOS, _rango_mes, hoy
from app.seguridad import requiere_sesion

router = APIRouter(prefix="/api/facturacion", tags=["facturacion"])
solo_admin = requiere_sesion("admin")

MAX_VENTAS = 1_000_000
MAX_PUNTOS = Decimal("99999999.99")  # DECIMAL(10,2)
NUM_RE = re.compile(r"\d{1,9}(?:\.\d{1,2})?")


def _centavos(valor, fecha: str) -> int | None:
    if valor in (None, ""):
        return None
    s = str(valor).strip()
    if isinstance(valor, bool) or not NUM_RE.fullmatch(s) or int(Decimal(s) * 100) > MAX_CENTAVOS:
        raise HTTPException(422, f"{fecha}: monto no válido ({s[:20]})")
    return int(Decimal(s) * 100)


def _ventas(valor, fecha: str) -> int | None:
    if valor in (None, ""):
        return None
    if isinstance(valor, bool) or not isinstance(valor, int) or not 0 <= valor <= MAX_VENTAS:
        raise HTTPException(422, f"{fecha}: ventas no válidas")
    return valor


def _puntos(valor, fecha: str) -> Decimal | None:
    if valor in (None, ""):
        return None
    s = str(valor).strip()
    if isinstance(valor, bool) or not NUM_RE.fullmatch(s) or Decimal(s) > MAX_PUNTOS:
        raise HTTPException(422, f"{fecha}: puntos no válidos ({s[:20]})")
    return Decimal(s)


class CeldaCuenta(BaseModel):
    monto: str | None = None   # '1234.56', punto decimal
    ventas: int | None = None


class Dia(BaseModel):
    fecha: str
    cuentas: dict[str, CeldaCuenta] = Field(default_factory=dict)
    puntos: str | None = None
    ventas: int | None = None   # total de ventas del día (todas las cuentas)


class Mes(BaseModel):
    dias: list[Dia] = Field(default_factory=list, max_length=31)
    # El `actualizado` que el navegador leyó: si alguien guardó después, 409 en vez de pisarlo.
    base: str | None = None


async def _actualizado(con, inicio: date, siguiente: date):
    r = (await con.execute(text(
        "SELECT actualizado, actualizado_por FROM ("
        " SELECT actualizado, actualizado_por FROM facturacion_cuentas WHERE fecha >= :i AND fecha < :s"
        " UNION ALL"
        " SELECT actualizado, actualizado_por FROM facturacion_puntos WHERE fecha >= :i AND fecha < :s"
        ") t ORDER BY actualizado DESC LIMIT 1"), {"i": inicio, "s": siguiente})).first()
    return (r[0].isoformat() + "Z", r[1]) if r else (None, None)


def _mes_anterior(inicio: date) -> str:
    a = inicio.replace(year=inicio.year - 1, month=12) if inicio.month == 1 else inicio.replace(month=inicio.month - 1)
    return a.strftime("%Y-%m")


async def dias_mes(con, inicio: date, siguiente: date) -> dict[date, dict]:
    """Por día: monto de cada cuenta, ventas del día y puntos. Las ventas del día son el
    total anotado en la columna de totales o, si está vacío, la suma de las cuentas."""
    rango = {"i": inicio, "s": siguiente}
    dias: dict[date, dict] = {}
    nuevo = lambda: {"cuentas": {}, "ventas_cuentas": None, "ventas_dia": None, "puntos": Decimal(0)}
    for f in (await con.execute(text(
            "SELECT fecha, cuenta, monto_centavos, ventas FROM facturacion_cuentas"
            " WHERE fecha >= :i AND fecha < :s"), rango)).mappings():
        if f["cuenta"] not in POR_CLAVE:
            continue
        d = dias.setdefault(f["fecha"], nuevo())
        d["cuentas"][f["cuenta"]] = {"monto_centavos": f["monto_centavos"] or 0, "ventas": f["ventas"] or 0}
        if f["ventas"] is not None:
            d["ventas_cuentas"] = (d["ventas_cuentas"] or 0) + f["ventas"]
    for f in (await con.execute(text(
            "SELECT fecha, puntos, ventas FROM facturacion_puntos WHERE fecha >= :i AND fecha < :s"),
            rango)).mappings():
        d = dias.setdefault(f["fecha"], nuevo())
        d["ventas_dia"], d["puntos"] = f["ventas"], f["puntos"] or Decimal(0)
    for d in dias.values():
        d["monto_centavos"] = sum(c["monto_centavos"] for c in d["cuentas"].values())
        d["ventas"] = d["ventas_dia"] if d["ventas_dia"] is not None else (d["ventas_cuentas"] or 0)
    return dict(sorted(dias.items()))


async def resumen_mes(con, inicio: date, siguiente: date) -> dict:
    """Totales de facturación de un mes: inversión, ventas, puntos y monto/ventas por cuenta."""
    dias = await dias_mes(con, inicio, siguiente)
    cuentas = {c.clave: {"monto_centavos": 0, "ventas": 0} for c in CUENTAS}
    for d in dias.values():
        for clave, c in d["cuentas"].items():
            cuentas[clave]["monto_centavos"] += c["monto_centavos"]
            cuentas[clave]["ventas"] += c["ventas"]
    return {"mes": inicio.strftime("%Y-%m"), "monto_centavos": sum(d["monto_centavos"] for d in dias.values()),
            "ventas": sum(d["ventas"] for d in dias.values()),
            "puntos": f"{sum((d['puntos'] for d in dias.values()), Decimal(0)):.2f}", "cuentas": cuentas}


@router.get("")
async def mes(mes: str | None = Query(None, max_length=7), _: dict = Depends(solo_admin)):
    inicio, siguiente = _rango_mes(mes)
    rango = {"i": inicio, "s": siguiente}
    dias: dict[str, dict] = {}
    async with db.engine.connect() as con:
        for f in (await con.execute(text(
                "SELECT fecha, cuenta, monto_centavos, ventas FROM facturacion_cuentas"
                " WHERE fecha >= :i AND fecha < :s"), rango)).mappings():
            if f["cuenta"] not in POR_CLAVE:
                continue
            d = dias.setdefault(f["fecha"].isoformat(), {"cuentas": {}, "puntos": None, "ventas": None})
            d["cuentas"][f["cuenta"]] = {"monto_centavos": f["monto_centavos"], "ventas": f["ventas"]}
        for f in (await con.execute(text(
                "SELECT fecha, puntos, ventas FROM facturacion_puntos WHERE fecha >= :i AND fecha < :s"),
                rango)).mappings():
            d = dias.setdefault(f["fecha"].isoformat(), {"cuentas": {}, "puntos": None, "ventas": None})
            d["puntos"] = None if f["puntos"] is None else str(f["puntos"])
            d["ventas"] = f["ventas"]
        anterior = await resumen_mes(con, *_rango_mes(_mes_anterior(inicio)))
        meses = [f"{f[0]:04d}-{f[1]:02d}" for f in await con.execute(text(
            "SELECT DISTINCT YEAR(fecha), MONTH(fecha) FROM facturacion_cuentas"
            " UNION SELECT DISTINCT YEAR(fecha), MONTH(fecha) FROM facturacion_puntos"))]
        actualizado, por = await _actualizado(con, inicio, siguiente)
        # Gasto del mes según el informe mensual de Google Ads (PDF), por cuenta. Informativo.
        gasto_google = {f["cuenta"]: int(f["monto_centavos"]) for f in (await con.execute(text(
            "SELECT cuenta, monto_centavos FROM gasto_mensual WHERE mes = :m AND monto_centavos > 0"),
            {"m": inicio.strftime("%Y-%m")})).mappings()}
    # Los 12 meses del año en curso siempre están en el selector, tengan datos o no.
    del_anio = {f"{hoy().year}-{m:02d}" for m in range(1, 13)}
    meses = sorted(set(meses) | del_anio | {inicio.strftime("%Y-%m")}, reverse=True)[:48]
    return {"mes": inicio.strftime("%Y-%m"), "meses": meses, "hoy": hoy().isoformat(),
            "cuentas": [c._asdict() for c in CUENTAS], "dias": dias,
            "actualizado": actualizado, "actualizado_por": por, "anterior": anterior,
            "gasto_google": gasto_google or None}


@router.put("/{mes}")
async def guardar(mes: str, datos: Mes, request: Request, admin: dict = Depends(solo_admin)):
    inicio, siguiente = _rango_mes(mes)
    filas_cuentas, filas_puntos, vistas = [], [], set()
    ahora, por = db.ahora_utc(), admin["username"]
    for d in datos.dias:
        try:
            fecha = date.fromisoformat(d.fecha)
        except ValueError:
            raise HTTPException(422, f"Fecha no válida: {d.fecha[:20]}")
        if not inicio <= fecha < siguiente:
            raise HTTPException(422, f"{d.fecha} no es de {mes}")
        if fecha in vistas:
            raise HTTPException(422, f"{d.fecha} viene repetida")
        vistas.add(fecha)
        for clave, celda in d.cuentas.items():
            if clave not in POR_CLAVE:
                raise HTTPException(422, f"Cuenta no válida: {clave[:40]}")
            monto, ventas = _centavos(celda.monto, d.fecha), _ventas(celda.ventas, d.fecha)
            if monto is not None or ventas is not None:
                filas_cuentas.append({"f": fecha, "c": clave, "m": monto, "v": ventas, "a": ahora, "p": por})
        puntos, ventas_dia = _puntos(d.puntos, d.fecha), _ventas(d.ventas, d.fecha)
        if puntos is not None or ventas_dia is not None:
            filas_puntos.append({"f": fecha, "pt": puntos, "v": ventas_dia, "a": ahora, "p": por})

    rango = {"i": inicio, "s": siguiente}
    async with db.engine.begin() as con:
        # Bloquea el mes para que dos guardados a la vez no se mezclen.
        await con.execute(text("SELECT fecha FROM facturacion_cuentas WHERE fecha >= :i AND fecha < :s"
                               " FOR UPDATE"), rango)
        await con.execute(text("SELECT fecha FROM facturacion_puntos WHERE fecha >= :i AND fecha < :s"
                               " FOR UPDATE"), rango)
        actual, quien = await _actualizado(con, inicio, siguiente)
        if actual and datos.base != actual:
            raise HTTPException(409, f"{quien} guardó cambios en este mes mientras editabas."
                                     " Recarga la página para verlos antes de guardar.")
        # Solo las cuentas actuales: si una se quita de CUENTAS, sus datos se conservan.
        claves = {f"c{i}": c.clave for i, c in enumerate(CUENTAS)}
        await con.execute(text("DELETE FROM facturacion_cuentas WHERE fecha >= :i AND fecha < :s AND cuenta IN ("
                               + ", ".join(f":{k}" for k in claves) + ")"), {**rango, **claves})
        await con.execute(text("DELETE FROM facturacion_puntos WHERE fecha >= :i AND fecha < :s"), rango)
        if filas_cuentas:
            await con.execute(text(
                "INSERT INTO facturacion_cuentas (fecha, cuenta, monto_centavos, ventas, actualizado,"
                " actualizado_por) VALUES (:f, :c, :m, :v, :a, :p)"), filas_cuentas)
        if filas_puntos:
            await con.execute(text(
                "INSERT INTO facturacion_puntos (fecha, puntos, ventas, actualizado, actualizado_por)"
                " VALUES (:f, :pt, :v, :a, :p)"), filas_puntos)
        await auditoria.registrar(request, "facturacion", por,
                                  f"{mes}: {len(vistas)} días enviados", con=con)
        nuevo, _ = await _actualizado(con, inicio, siguiente)
    return {"ok": True, "actualizado": nuevo}
