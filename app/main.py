"""Portal de pagos de Google Ads: aplicación FastAPI.

Arranque: uvicorn app.main:app --host 127.0.0.1 --port 8100 --proxy-headers
"""
from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from slowapi.errors import RateLimitExceeded
from sqlalchemy import text

from app import config, db
from app.limites import limiter
from app.routers import auth, facturacion, recibos, usuarios
from app.seguridad import poner_cookie

CSP = ("default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com;"
       " font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self';"
       " object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")
METODOS_SEGUROS = {"GET", "HEAD", "OPTIONS"}


@asynccontextmanager
async def ciclo_de_vida(_app: FastAPI):
    if db.engine is None:
        db.iniciar_engine()
    await db.preparar_bd()
    config.RECIBOS_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    yield
    await db.cerrar_engine()


app = FastAPI(title=f"Portal de pagos de Google Ads · {config.EMPRESA}", lifespan=ciclo_de_vida,
              docs_url=None, redoc_url=None, openapi_url=None)
app.state.limiter = limiter


@app.exception_handler(RateLimitExceeded)
async def _demasiadas(_request: Request, _exc: RateLimitExceeded):
    return JSONResponse({"detail": "Demasiados intentos desde esta conexión. Espera un momento."},
                        status_code=429)


def _origen_valido(request: Request) -> bool:
    """Defensa CSRF además de SameSite=Lax: el Origin (o Referer) debe ser el del portal."""
    origen = request.headers.get("origin")
    if origen:
        return origen.rstrip("/") in config.ORIGENES
    referer = request.headers.get("referer", "")
    return any(referer == o or referer.startswith(o + "/") for o in config.ORIGENES)


@app.middleware("http")
async def seguridad(request: Request, call_next):
    if (request.method not in METODOS_SEGUROS and request.url.path.startswith("/api/")
            and not _origen_valido(request)):
        resp = JSONResponse({"detail": "Origen no permitido"}, status_code=403)
    else:
        resp = await call_next(request)

    # Sesión deslizante: requiere_sesion dejó un token nuevo si quedaban < 6 h.
    if token := getattr(request.state, "token_nuevo", None):
        if "set-cookie" not in resp.headers:  # el logout ya borró la cookie
            poner_cookie(resp, token)

    h = resp.headers
    if h.get("content-type", "").startswith("application/pdf"):
        # El visor de PDF del navegador falla con object-src 'none'; aquí basta con no enmarcar.
        h["Content-Security-Policy"] = "frame-ancestors 'none'"
    else:
        h.setdefault("Content-Security-Policy", CSP)
    h["X-Frame-Options"] = "DENY"
    h["X-Content-Type-Options"] = "nosniff"
    h["Referrer-Policy"] = "same-origin"
    h["Cross-Origin-Opener-Policy"] = "same-origin"
    h["Permissions-Policy"] = "camera=(), microphone=(), geolocation=(), payment=()"
    if config.PRODUCCION:
        h["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    if request.url.path.startswith("/api/"):
        h.setdefault("Cache-Control", "no-store")
    elif "/vendor/" in request.url.path:
        # Librerías con la versión en el nombre: no cambian nunca.
        h["Cache-Control"] = "public, max-age=31536000, immutable"
    else:
        # Páginas, CSS, JS e iconos: el navegador revalida (ETag) y recibe siempre la última versión.
        h.setdefault("Cache-Control", "no-cache")
    return resp


# Comprime JSON, HTML, CSS y JS: en datos móviles three.js pasa de ~690 KB a ~170 KB.
app.add_middleware(GZipMiddleware, minimum_size=1024)
app.add_middleware(CORSMiddleware, allow_origins=config.ORIGENES, allow_credentials=True,
                   allow_methods=["GET", "POST", "PUT", "PATCH"], allow_headers=["Content-Type"])

app.include_router(auth.router)
app.include_router(usuarios.router)
app.include_router(recibos.router)
app.include_router(facturacion.router)


@app.get("/api/salud")
async def salud():
    async with db.engine.connect() as con:
        await con.execute(text("SELECT 1"))
    return {"ok": True}


# Las páginas se sirven siempre; cada una comprueba la sesión desde su JS.
app.mount("/", StaticFiles(directory=config.FRONTEND, html=True), name="frontend")
