"""Configuración del portal, leída de variables de entorno (ver .env.example).

Los secretos (JWT_SECRET, credenciales de la BD) solo viven en el .env del servidor,
nunca en el código ni en git.
"""
from __future__ import annotations

import hashlib
import hmac
import os
import re
from pathlib import Path
from urllib.parse import quote_plus
from zoneinfo import ZoneInfo

try:  # En local se carga el .env; en producción systemd ya pasa las variables.
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:  # pragma: no cover
    pass

BASE = Path(__file__).resolve().parent.parent
FRONTEND = BASE / "frontend"


def _env(nombre: str, defecto: str | None = None) -> str:
    valor = os.environ.get(nombre, defecto)
    if valor is None or valor == "":
        raise RuntimeError(f"Falta la variable de entorno {nombre} (ver .env.example)")
    return valor


ENTORNO = os.environ.get("PORTAL_ENV", "production")  # production | local
PRODUCCION = ENTORNO != "local"

EMPRESA = _env("EMPRESA", "Mi Empresa")
# Clave corta de la empresa (solo letras, números y guiones) para derivar la clave del JWT.
EMPRESA_CLAVE = re.sub(r"[^a-z0-9-]+", "-", EMPRESA.lower()).strip("-") or "empresa"

# Orígenes permitidos (CORS y comprobación de Origin). Ej.: https://empresa.com
ORIGENES = [o.strip().rstrip("/") for o in _env(
    "PORTAL_ORIGEN", "http://localhost:8100,http://127.0.0.1:8100").split(",") if o.strip()]
# Ruta bajo la que nginx publica el portal (empresa.com/portal → /portal). Limita la cookie.
COOKIE_PATH = os.environ.get("COOKIE_PATH", "/") or "/"

ZONA = ZoneInfo(_env("ZONA_HORARIA", "America/El_Salvador"))

_JWT_SECRET = _env("JWT_SECRET")
if PRODUCCION and len(_JWT_SECRET) < 32:
    raise RuntimeError("JWT_SECRET debe tener al menos 32 caracteres")
# Clave derivada: si JWT_SECRET se comparte con otro sistema, sus tokens no sirven aquí.
CLAVE_JWT = hmac.new(_JWT_SECRET.encode(), f"portal-{EMPRESA_CLAVE}".encode(),
                     hashlib.sha256).digest()

SESION_HORAS = 12
RENOVAR_SI_QUEDAN_HORAS = 6
COOKIE_SESION = "portal_token"

LOGIN_MAX_FALLOS = 8
LOGIN_BLOQUEO_MIN = 15
LOGIN_LIMITE_IP = os.environ.get("LOGIN_LIMITE_IP", "10/minute")


def _url_bd() -> str:
    if url := os.environ.get("DATABASE_URL"):
        return url
    return "mysql+aiomysql://{u}:{p}@{h}:{port}/{bd}?charset=utf8mb4".format(
        u=quote_plus(_env("DB_USER")), p=quote_plus(_env("DB_PASSWORD")),
        h=_env("DB_HOST", "127.0.0.1"), port=_env("DB_PORT", "3306"), bd=_env("DB_NAME"))


URL_BD = _url_bd()

RECIBOS_DIR = Path(os.environ.get("RECIBOS_DIR") or "datos_privados/recibos_google")
if not RECIBOS_DIR.is_absolute():
    RECIBOS_DIR = BASE / RECIBOS_DIR
MAX_PDF_BYTES = 10 * 1024 * 1024
MAX_ARCHIVOS = 20
ESCANEO_TIMEOUT_S = 20
