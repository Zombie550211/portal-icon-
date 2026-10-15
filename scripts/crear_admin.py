"""Crea el primer usuario admin (o un admin más).

Uso:
    python -m scripts.crear_admin                     # pregunta los datos
    docker compose exec app python -m scripts.crear_admin

La contraseña se pide sin eco y nunca se pasa por la línea de comandos.
"""
from __future__ import annotations

import asyncio
import getpass
import re
import sys

from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app import db
from app.seguridad import PASSWORD_MIN, hash_password


async def crear(username: str, nombre: str, password: str) -> None:
    db.iniciar_engine()
    try:
        await db.preparar_bd()
        async with db.engine.begin() as con:
            await con.execute(text(
                "INSERT INTO portal_users (username, nombre, password_hash, rol, activo, version,"
                " creado, creado_por) VALUES (:u, :n, :h, 'admin', 1, 1, :c, 'crear_admin')"),
                {"u": username, "n": nombre, "h": hash_password(password), "c": db.ahora_utc()})
            await con.execute(text(
                "INSERT INTO portal_auditoria (creado, usuario, accion, detalle, ip)"
                " VALUES (:c, 'crear_admin', 'usuario_creado', :d, NULL)"),
                {"c": db.ahora_utc(), "d": f"{username} (rol admin, desde la consola)"})
    finally:
        await db.cerrar_engine()


def main() -> int:
    username = input("Usuario: ").strip()
    if not re.fullmatch(r"[A-Za-z0-9._@-]{3,150}", username):
        print("Usuario inválido: 3 o más caracteres (letras, números, . _ @ -)")
        return 1
    nombre = input("Nombre visible: ").strip() or username
    password = getpass.getpass(f"Contraseña (mín. {PASSWORD_MIN} caracteres): ")
    if len(password) < PASSWORD_MIN or len(password.encode()) > 72:
        print(f"La contraseña debe tener entre {PASSWORD_MIN} caracteres y 72 bytes")
        return 1
    if getpass.getpass("Repite la contraseña: ") != password:
        print("Las contraseñas no coinciden")
        return 1
    try:
        asyncio.run(crear(username, nombre[:150], password))
    except IntegrityError:
        print(f"Ya existe un usuario «{username}»")
        return 1
    print(f"Admin «{username}» creado.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
