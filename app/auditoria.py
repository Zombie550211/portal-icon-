"""Registro de auditoría: quién hizo qué, cuándo y desde qué IP."""
from __future__ import annotations

from fastapi import Request
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection

from app import db
from app.seguridad import ip_cliente

_SQL = text("INSERT INTO portal_auditoria (creado, usuario, accion, detalle, ip)"
            " VALUES (:creado, :usuario, :accion, :detalle, :ip)")


async def registrar(request: Request, accion: str, usuario: str | None = None,
                    detalle: str | None = None, con: AsyncConnection | None = None) -> None:
    """Guarda un evento. Si se pasa `con`, va dentro de esa transacción."""
    valores = {"creado": db.ahora_utc(), "usuario": (usuario or None) and usuario[:150],
               "accion": accion[:40], "detalle": (detalle or None) and detalle[:500],
               "ip": ip_cliente(request)}
    if con is not None:
        await con.execute(_SQL, valores)
        return
    async with db.engine.begin() as c:
        await c.execute(_SQL, valores)
