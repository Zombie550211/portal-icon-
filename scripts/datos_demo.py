"""Llena una base LOCAL con datos de prueba inventados, para ver el portal con contenido.

Uso:
    docker compose exec app python -m scripts.datos_demo
    python -m scripts.datos_demo          # con el .env apuntando a la BD local

Crea, si no existen:
- dos usuarios de demostración (demo-admin y demo-usuario, contraseña DEMO_PASSWORD);
- recibos de los últimos 3 meses en las cuentas de CUENTAS, con su PDF de ejemplo;
- la tabla de facturación de esos meses.

Todo es ficticio (Billing ID 9xxx-…, tarjetas •••• 0000). Se puede ejecutar varias veces:
lo que ya está no se duplica. Se niega a correr con PORTAL_ENV=production.
"""
from __future__ import annotations

import asyncio
import hashlib
import os
import random
import sys
from datetime import date, timedelta
from decimal import Decimal
from uuid import uuid4

from sqlalchemy import text

from app import config, db
from app.cuentas import CUENTAS
from app.routers.recibos import hoy as hoy_negocio
from app.seguridad import hash_password
from scripts.pdf_ejemplo import recibo_en

DEMO_PASSWORD = "demo-portal-2026"
USUARIOS = [("demo-admin", "Admin de demostración", "admin"), ("demo-usuario", "Usuario de demostración", "usuario")]
MESES_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
METODOS = ["Mastercard •••• 0000", "Visa •••• 0000"]


def meses_recientes(hoy: date, n: int = 3) -> list[date]:
    """Primer día de los n meses hasta el actual, del más viejo al más nuevo."""
    meses, d = [], hoy.replace(day=1)
    for _ in range(n):
        meses.append(d)
        d = (d - timedelta(days=1)).replace(day=1)
    return meses[::-1]


def dias_del_mes(inicio: date, hasta: date) -> list[date]:
    dias, d = [], inicio
    while d.month == inicio.month and d <= hasta:
        dias.append(d)
        d += timedelta(days=1)
    return dias


async def crear_usuarios(con) -> int:
    nuevos = 0
    for username, nombre, rol in USUARIOS:
        if (await con.execute(text("SELECT 1 FROM portal_users WHERE username = :u"), {"u": username})).first():
            continue
        await con.execute(text(
            "INSERT INTO portal_users (username, nombre, password_hash, rol, activo, version, creado, creado_por)"
            " VALUES (:u, :n, :h, :r, 1, 1, :c, 'datos_demo')"),
            {"u": username, "n": nombre, "h": hash_password(DEMO_PASSWORD), "r": rol, "c": db.ahora_utc()})
        nuevos += 1
    return nuevos


async def crear_recibos(con, azar: random.Random, hoy: date) -> int:
    billing = {c.clave: f"9{i:03d}-0000-{1000 + i:04d}" for i, c in enumerate(CUENTAS)}
    config.RECIBOS_DIR.mkdir(parents=True, exist_ok=True)
    nuevos = 0
    for inicio in meses_recientes(hoy):
        dias = dias_del_mes(inicio, hoy)
        for fecha in sorted(azar.sample(dias, min(len(dias), 9))):
            cuenta = azar.choice(CUENTAS)
            centavos = azar.randrange(150, 1800) * 100 + azar.choice([0, 25, 50, 75])
            monto = f"${Decimal(centavos) / 100:,.2f}"
            metodo = azar.choice(METODOS)
            # Todos los sorteos van antes de cualquier `continue`: así cada ejecución genera
            # exactamente los mismos recibos y lo que ya existe se reconoce por su SHA-256.
            # Lo de hace más de una semana ya está conciliado casi siempre.
            conciliado = azar.random() < .8 and fecha < hoy - timedelta(days=7)
            pdf = recibo_en(fecha=f"{MESES_EN[fecha.month - 1]} {fecha.day}, {fecha.year}",
                            billing=billing[cuenta.clave], metodo=metodo, monto=monto,
                            extra=f"Demo {cuenta.clave} {fecha.isoformat()}")
            sha = hashlib.sha256(pdf).hexdigest()
            if (await con.execute(text("SELECT 1 FROM recibos_google WHERE sha256 = :s"), {"s": sha})).first():
                continue
            ruta = f"{uuid4().hex}.pdf"
            fd = os.open(config.RECIBOS_DIR / ruta, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "wb") as f:
                f.write(pdf)
            await con.execute(text(
                "INSERT INTO recibos_google (fecha_pago, cuenta, monto_centavos, billing_id, metodo_pago,"
                " archivo_nombre, archivo_ruta, sha256, subido_por, creado, conciliado, conciliado_por, conciliado_en)"
                " VALUES (:f, :c, :m, :b, :mp, :n, :r, :s, 'demo-usuario', :cr, :co, :cp, :ce)"),
                {"f": fecha, "c": cuenta.clave, "m": centavos, "b": billing[cuenta.clave], "mp": metodo,
                 "n": f"demo-{fecha.isoformat()}-{cuenta.clave}.pdf", "r": ruta, "s": sha, "cr": db.ahora_utc(),
                 "co": int(conciliado), "cp": "demo-admin" if conciliado else None,
                 "ce": db.ahora_utc() if conciliado else None})
            nuevos += 1
    return nuevos


async def crear_facturacion(con, azar: random.Random, hoy: date) -> int:
    meses = 0
    for inicio in meses_recientes(hoy):
        siguiente = (inicio + timedelta(days=32)).replace(day=1)
        if (await con.execute(text("SELECT 1 FROM facturacion_cuentas WHERE fecha >= :i AND fecha < :s LIMIT 1"),
                              {"i": inicio, "s": siguiente})).first():
            continue  # ese mes ya tiene facturación: no se toca
        filas, puntos = [], []
        for fecha in dias_del_mes(inicio, hoy):
            for cuenta in CUENTAS:
                if azar.random() < .25:
                    continue  # no todas las cuentas invierten todos los días
                filas.append({"f": fecha, "c": cuenta.clave, "m": azar.randrange(40, 1400) * 100 + azar.randrange(0, 100),
                              "v": None, "a": db.ahora_utc(), "p": "demo-admin"})
            # Como en producción: las ventas se anotan como total del día, no por cuenta.
            puntos.append({"f": fecha, "pt": Decimal(azar.randrange(30, 80)) / 2, "v": azar.randrange(20, 60),
                           "a": db.ahora_utc(), "p": "demo-admin"})
        await con.execute(text(
            "INSERT INTO facturacion_cuentas (fecha, cuenta, monto_centavos, ventas, actualizado, actualizado_por)"
            " VALUES (:f, :c, :m, :v, :a, :p)"), filas)
        await con.execute(text(
            "INSERT INTO facturacion_puntos (fecha, puntos, ventas, actualizado, actualizado_por)"
            " VALUES (:f, :pt, :v, :a, :p)"), puntos)
        meses += 1
    return meses


async def main() -> int:
    if config.PRODUCCION:
        print("Solo para entornos locales (PORTAL_ENV=local). No se ha tocado nada.")
        return 1
    hoy = hoy_negocio()  # en la zona horaria del negocio
    azar = random.Random(2026)  # siempre los mismos datos
    db.iniciar_engine()
    try:
        await db.preparar_bd()
        async with db.engine.begin() as con:
            usuarios = await crear_usuarios(con)
            recibos = await crear_recibos(con, azar, hoy)
            meses = await crear_facturacion(con, azar, hoy)
            await con.execute(text(
                "INSERT INTO portal_auditoria (creado, usuario, accion, detalle, ip)"
                " VALUES (:c, 'datos_demo', 'datos_demo', :d, NULL)"),
                {"c": db.ahora_utc(), "d": f"{usuarios} usuarios, {recibos} recibos, {meses} meses de facturación"})
    finally:
        await db.cerrar_engine()
    print(f"Listo: {usuarios} usuarios, {recibos} recibos y {meses} meses de facturación nuevos.")
    print(f"Entra con demo-admin o demo-usuario · contraseña: {DEMO_PASSWORD}")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
