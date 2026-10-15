"""Login, logout y datos de la sesión actual."""
from __future__ import annotations

from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import text

from app import auditoria, config, db
from app.limites import limiter
from app.seguridad import borrar_cookie, crear_token, poner_cookie, requiere_sesion, verificar_password

router = APIRouter(prefix="/api", tags=["sesión"])

# Siempre el mismo mensaje: no dice si el usuario existe, está inactivo o bloqueado.
ERROR_LOGIN = "Usuario o contraseña incorrectos. Tras varios intentos fallidos, espera 15 minutos."


class Login(BaseModel):
    username: str = Field(min_length=1, max_length=150)
    password: str = Field(min_length=1, max_length=200)


@router.get("/portal")
async def portal():
    """Datos públicos para pintar el login: nombre de la empresa y zona horaria."""
    hoy = datetime.now(config.ZONA).date()
    return {"empresa": config.EMPRESA, "zona_horaria": str(config.ZONA), "hoy": hoy.isoformat()}


@router.post("/auth/login")
@limiter.limit(config.LOGIN_LIMITE_IP)
async def login(request: Request, response: Response, datos: Login):
    username = datos.username.strip()
    ahora = db.ahora_utc()
    usuario = None

    async with db.engine.begin() as con:
        fila = (await con.execute(text(
            "SELECT id, username, password_hash, activo, version, fallos, bloqueado_hasta"
            " FROM portal_users WHERE username = :u FOR UPDATE"), {"u": username})).mappings().first()
        bloqueado = bool(fila and fila["bloqueado_hasta"] and fila["bloqueado_hasta"] > ahora)
        # Se verifica siempre (con un hash de relleno si no existe) para que tarde lo mismo.
        correcta = verificar_password(datos.password, fila["password_hash"] if fila else None)

        if fila and correcta and fila["activo"] and not bloqueado:
            usuario = fila
            await con.execute(text(
                "UPDATE portal_users SET fallos = 0, bloqueado_hasta = NULL WHERE id = :id"),
                {"id": fila["id"]})
        elif fila and not bloqueado:
            fallos = fila["fallos"] + 1
            hasta = None
            if fallos >= config.LOGIN_MAX_FALLOS:
                hasta, fallos = ahora + timedelta(minutes=config.LOGIN_BLOQUEO_MIN), 0
            await con.execute(text(
                "UPDATE portal_users SET fallos = :f, bloqueado_hasta = :h WHERE id = :id"),
                {"f": fallos, "h": hasta, "id": fila["id"]})
            if hasta:
                await auditoria.registrar(request, "login_bloqueado", username,
                                          f"{config.LOGIN_MAX_FALLOS} fallos seguidos", con=con)

    if usuario is None:
        await auditoria.registrar(request, "login_fallido", username)
        raise HTTPException(401, ERROR_LOGIN)

    poner_cookie(response, crear_token(usuario["id"], usuario["version"]))
    await auditoria.registrar(request, "login", usuario["username"])
    return {"ok": True}


@router.post("/auth/logout")
async def logout(response: Response):
    borrar_cookie(response)
    return {"ok": True}


@router.get("/auth/yo")
async def yo(usuario: dict = Depends(requiere_sesion())):
    return {**usuario, "empresa": config.EMPRESA}
