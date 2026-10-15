"""Gestión de usuarios del portal (solo admin). Cada cambio queda en la auditoría."""
from __future__ import annotations

import re
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncConnection

from app import auditoria, db
from app.seguridad import hash_password, requiere_sesion, validar_password

router = APIRouter(prefix="/api/usuarios", tags=["usuarios"])
solo_admin = requiere_sesion("admin")

_USERNAME = re.compile(r"[A-Za-z0-9._@-]{3,150}")


class NuevoUsuario(BaseModel):
    username: str = Field(max_length=150)
    nombre: str = Field(min_length=1, max_length=150)
    password: str = Field(max_length=200)
    rol: Literal["admin", "usuario"] = "usuario"


class CambioUsuario(BaseModel):
    activo: bool | None = None
    rol: Literal["admin", "usuario"] | None = None
    nombre: str | None = Field(None, min_length=1, max_length=150)


class CambioPassword(BaseModel):
    password: str = Field(max_length=200)


async def _usuario(con: AsyncConnection, usuario_id: int) -> dict:
    fila = (await con.execute(text(
        "SELECT id, username, nombre, rol, activo FROM portal_users WHERE id = :id FOR UPDATE"),
        {"id": usuario_id})).mappings().first()
    if not fila:
        raise HTTPException(404, "Usuario no encontrado")
    return dict(fila)


async def _quedan_admins(con: AsyncConnection, excepto: int) -> bool:
    n = (await con.execute(text(
        "SELECT COUNT(*) FROM portal_users WHERE rol = 'admin' AND activo = 1 AND id <> :id"),
        {"id": excepto})).scalar_one()
    return n > 0


@router.get("")
async def listar(_: dict = Depends(solo_admin)):
    async with db.engine.connect() as con:
        filas = (await con.execute(text(
            "SELECT id, username, nombre, rol, activo, creado, creado_por,"
            " (bloqueado_hasta IS NOT NULL AND bloqueado_hasta > UTC_TIMESTAMP()) AS bloqueado"
            " FROM portal_users ORDER BY activo DESC, username"))).mappings().all()
    return [{**f, "activo": bool(f["activo"]), "bloqueado": bool(f["bloqueado"]),
             "creado": f["creado"].isoformat() + "Z"} for f in filas]


@router.post("", status_code=201)
async def crear(datos: NuevoUsuario, request: Request, admin: dict = Depends(solo_admin)):
    username = datos.username.strip()
    if not _USERNAME.fullmatch(username):
        raise HTTPException(422, "El usuario debe tener 3 o más caracteres: letras, números, . _ @ -")
    validar_password(datos.password)
    try:
        async with db.engine.begin() as con:
            r = await con.execute(text(
                "INSERT INTO portal_users (username, nombre, password_hash, rol, activo, version,"
                " creado, creado_por) VALUES (:u, :n, :h, :r, 1, 1, :c, :por)"),
                {"u": username, "n": datos.nombre.strip(), "h": hash_password(datos.password),
                 "r": datos.rol, "c": db.ahora_utc(), "por": admin["username"]})
            await auditoria.registrar(request, "usuario_creado", admin["username"],
                                      f"{username} (rol {datos.rol})", con=con)
    except IntegrityError:
        raise HTTPException(409, "Ya existe un usuario con ese nombre")
    return {"id": r.lastrowid}


@router.patch("/{usuario_id}")
async def cambiar(usuario_id: int, datos: CambioUsuario, request: Request,
                  admin: dict = Depends(solo_admin)):
    async with db.engine.begin() as con:
        u = await _usuario(con, usuario_id)
        cambios = []
        if datos.nombre is not None and datos.nombre.strip() != u["nombre"]:
            await con.execute(text("UPDATE portal_users SET nombre = :n WHERE id = :id"),
                              {"n": datos.nombre.strip(), "id": usuario_id})
            cambios.append("nombre")
        if datos.rol is not None and datos.rol != u["rol"]:
            if u["rol"] == "admin" and not await _quedan_admins(con, usuario_id):
                raise HTTPException(409, "Tiene que quedar al menos un admin activo")
            await con.execute(text("UPDATE portal_users SET rol = :r WHERE id = :id"),
                              {"r": datos.rol, "id": usuario_id})
            cambios.append(f"rol → {datos.rol}")
        if datos.activo is not None and datos.activo != bool(u["activo"]):
            if not datos.activo:
                if usuario_id == admin["id"]:
                    raise HTTPException(409, "No puedes desactivar tu propio usuario")
                if u["rol"] == "admin" and not await _quedan_admins(con, usuario_id):
                    raise HTTPException(409, "Tiene que quedar al menos un admin activo")
            # Al desactivar sube la versión: se cierran todas sus sesiones.
            await con.execute(text(
                "UPDATE portal_users SET activo = :a, version = version + :v, fallos = 0,"
                " bloqueado_hasta = NULL WHERE id = :id"),
                {"a": int(datos.activo), "v": 0 if datos.activo else 1, "id": usuario_id})
            cambios.append("activado" if datos.activo else "desactivado")
        if cambios:
            await auditoria.registrar(request, "usuario_cambiado", admin["username"],
                                      f"{u['username']}: {', '.join(cambios)}", con=con)
    return {"ok": True, "cambios": cambios}


@router.put("/{usuario_id}/password")
async def cambiar_password(usuario_id: int, datos: CambioPassword, request: Request,
                           admin: dict = Depends(solo_admin)):
    validar_password(datos.password)
    async with db.engine.begin() as con:
        u = await _usuario(con, usuario_id)
        # Sube la versión: todas las sesiones abiertas de ese usuario dejan de valer.
        await con.execute(text(
            "UPDATE portal_users SET password_hash = :h, version = version + 1, fallos = 0,"
            " bloqueado_hasta = NULL WHERE id = :id"),
            {"h": hash_password(datos.password), "id": usuario_id})
        await auditoria.registrar(request, "password_cambiada", admin["username"],
                                  u["username"], con=con)
    return {"ok": True}
