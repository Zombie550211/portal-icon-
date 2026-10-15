"""Contraseñas, sesión (JWT en cookie HttpOnly) y control de acceso por rol.

La sesión es un JWT firmado con HS256 y la clave derivada de config.CLAVE_JWT.
Lleva el id del usuario y su `version`: en cada petición se lee el usuario de la BD
y, si está desactivado o su versión cambió (cambio de contraseña, desactivación),
el token deja de valer aunque no haya caducado.
"""
from __future__ import annotations

import time
from typing import Any

import bcrypt
import jwt
from fastapi import HTTPException, Request, Response
from sqlalchemy import text

from app import config, db

ROLES = ("admin", "usuario")
PASSWORD_MIN = 10

# Hash de relleno: se compara contra él cuando el usuario no existe, para que la
# respuesta tarde lo mismo y no delate qué usuarios hay.
_HASH_RELLENO = bcrypt.hashpw(b"relleno-sin-uso", bcrypt.gensalt(12)).decode()


# ---------- contraseñas ----------
def validar_password(password: str) -> None:
    if len(password) < PASSWORD_MIN:
        raise HTTPException(422, f"La contraseña debe tener al menos {PASSWORD_MIN} caracteres")
    if len(password.encode()) > 72:  # límite de bcrypt
        raise HTTPException(422, "La contraseña es demasiado larga (máx. 72 bytes)")


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt(12)).decode()


def verificar_password(password: str, hash_guardado: str | None) -> bool:
    datos = password.encode()[:72]
    try:
        return bcrypt.checkpw(datos, (hash_guardado or _HASH_RELLENO).encode()) and bool(hash_guardado)
    except ValueError:
        return False


# ---------- token y cookie ----------
def crear_token(usuario_id: int, version: int) -> str:
    ahora = int(time.time())
    return jwt.encode({"sub": str(usuario_id), "ver": version, "iat": ahora,
                       "exp": ahora + config.SESION_HORAS * 3600},
                      config.CLAVE_JWT, algorithm="HS256")


def poner_cookie(response: Response, token: str) -> None:
    response.set_cookie(config.COOKIE_SESION, token, max_age=config.SESION_HORAS * 3600,
                        path=config.COOKIE_PATH, httponly=True, secure=config.PRODUCCION,
                        samesite="lax")


def borrar_cookie(response: Response) -> None:
    response.delete_cookie(config.COOKIE_SESION, path=config.COOKIE_PATH, httponly=True,
                           secure=config.PRODUCCION, samesite="lax")


def ip_cliente(request: Request) -> str | None:
    # uvicorn corre con --proxy-headers detrás de nginx, así que es la IP real.
    return request.client.host if request.client else None


# ---------- dependencia de acceso ----------
def requiere_sesion(*roles: str):
    """Dependencia de FastAPI: exige una sesión válida y, si se indican, uno de los roles."""
    permitidos = set(roles) or set(ROLES)

    async def dependencia(request: Request) -> dict[str, Any]:
        token = request.cookies.get(config.COOKIE_SESION)
        if not token:
            raise HTTPException(401, "No has iniciado sesión")
        try:
            datos = jwt.decode(token, config.CLAVE_JWT, algorithms=["HS256"],
                               options={"require": ["exp", "iat", "sub", "ver"]})
            usuario_id = int(datos["sub"])
        except (jwt.InvalidTokenError, ValueError):
            raise HTTPException(401, "La sesión caducó o no es válida")

        async with db.engine.connect() as con:
            fila = (await con.execute(text(
                "SELECT id, username, nombre, rol, activo, version FROM portal_users WHERE id = :id"),
                {"id": usuario_id})).mappings().first()
        if not fila or not fila["activo"] or fila["version"] != datos["ver"]:
            raise HTTPException(401, "La sesión caducó o no es válida")
        if fila["rol"] not in permitidos:
            raise HTTPException(403, "No tienes permiso para esto")

        # Sesión deslizante: si quedan menos de 6 h, el middleware pone un token nuevo.
        if datos["exp"] - time.time() < config.RENOVAR_SI_QUEDAN_HORAS * 3600:
            request.state.token_nuevo = crear_token(fila["id"], fila["version"])
        return {"id": fila["id"], "username": fila["username"], "nombre": fila["nombre"],
                "rol": fila["rol"]}

    return dependencia
