"""Conexión a MySQL 8.4 (SQLAlchemy asíncrono, SQL escrito a mano en text()).

`ensure_table()` se ejecuta al arrancar: crea las tablas que no existan y añade
las columnas nuevas que falten (mirando information_schema). Así una versión nueva
del portal migra sola, sin herramienta aparte. Nunca borra ni modifica columnas.
"""
from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, create_async_engine

from app import config

engine: AsyncEngine | None = None

# Cada tabla: (CREATE TABLE inicial, {columna: definición} para las que se añadan después).
# Las columnas añadidas en versiones posteriores van en el diccionario; el CREATE
# también las incluye para instalaciones nuevas.
TABLAS: dict[str, tuple[str, dict[str, str]]] = {
    "portal_users": ("""
        CREATE TABLE IF NOT EXISTS portal_users (
            id              INT AUTO_INCREMENT PRIMARY KEY,
            username        VARCHAR(150) NOT NULL,
            nombre          VARCHAR(150) NOT NULL,
            password_hash   VARCHAR(100) NOT NULL,
            rol             VARCHAR(20)  NOT NULL DEFAULT 'usuario',
            activo          TINYINT(1)   NOT NULL DEFAULT 1,
            version         INT          NOT NULL DEFAULT 1,
            fallos          INT          NOT NULL DEFAULT 0,
            bloqueado_hasta DATETIME     NULL,
            creado          DATETIME     NOT NULL,
            creado_por      VARCHAR(150) NOT NULL,
            UNIQUE KEY uq_portal_users_username (username)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci""", {
        "rol": "VARCHAR(20) NOT NULL DEFAULT 'usuario'",
        "fallos": "INT NOT NULL DEFAULT 0",
        "bloqueado_hasta": "DATETIME NULL",
    }),
    "recibos_google": ("""
        CREATE TABLE IF NOT EXISTS recibos_google (
            id              INT AUTO_INCREMENT PRIMARY KEY,
            fecha_pago      DATE         NOT NULL,
            cuenta          VARCHAR(40)  NOT NULL,
            monto_centavos  INT          NOT NULL,
            billing_id      VARCHAR(14)  NULL,
            metodo_pago     VARCHAR(40)  NULL,
            archivo_nombre  VARCHAR(160) NOT NULL,
            archivo_ruta    VARCHAR(64)  NOT NULL,
            sha256          CHAR(64)     NOT NULL,
            subido_por      VARCHAR(150) NOT NULL,
            creado          DATETIME     NOT NULL,
            conciliado      TINYINT(1)   NOT NULL DEFAULT 0,
            conciliado_por  VARCHAR(150) NULL,
            conciliado_en   DATETIME     NULL,
            CONSTRAINT ck_recibos_google_monto CHECK (monto_centavos > 0),
            UNIQUE KEY uq_recibos_google_sha256 (sha256),
            KEY ix_recibos_google_fecha (fecha_pago),
            KEY ix_recibos_google_billing (billing_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci""", {
        "conciliado": "TINYINT(1) NOT NULL DEFAULT 0",
        "conciliado_por": "VARCHAR(150) NULL",
        "conciliado_en": "DATETIME NULL",
    }),
    # Facturación: lo que se anota a mano por día y cuenta (monto y ventas), y por día
    # (facturacion_puntos) los puntos y el total de ventas del día.
    "facturacion_cuentas": ("""
        CREATE TABLE IF NOT EXISTS facturacion_cuentas (
            fecha           DATE         NOT NULL,
            cuenta          VARCHAR(40)  NOT NULL,
            monto_centavos  INT          NULL,
            ventas          INT          NULL,
            actualizado     DATETIME     NOT NULL,
            actualizado_por VARCHAR(150) NOT NULL,
            PRIMARY KEY (fecha, cuenta)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci""", {}),
    "facturacion_puntos": ("""
        CREATE TABLE IF NOT EXISTS facturacion_puntos (
            fecha           DATE          NOT NULL PRIMARY KEY,
            puntos          DECIMAL(10,2) NULL,
            ventas          INT           NULL,
            actualizado     DATETIME      NOT NULL,
            actualizado_por VARCHAR(150)  NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci""", {
        "ventas": "INT NULL",
    }),
    # Gasto mensual por cuenta según el informe de Google Ads (PDF). Solo informativo: se muestra
    # junto a lo anotado en Facturación, no lo sustituye.
    "gasto_mensual": ("""
        CREATE TABLE IF NOT EXISTS gasto_mensual (
            mes             CHAR(7)       NOT NULL,
            cuenta          VARCHAR(40)   NOT NULL,
            monto_centavos  BIGINT        NOT NULL DEFAULT 0,
            clics           INT           NULL,
            impresiones     INT           NULL,
            conversiones    DECIMAL(12,2) NULL,
            fuente          VARCHAR(160)  NULL,
            actualizado     DATETIME      NOT NULL,
            actualizado_por VARCHAR(150)  NOT NULL,
            PRIMARY KEY (mes, cuenta)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci""", {}),
    "portal_auditoria": ("""
        CREATE TABLE IF NOT EXISTS portal_auditoria (
            id       BIGINT AUTO_INCREMENT PRIMARY KEY,
            creado   DATETIME     NOT NULL,
            usuario  VARCHAR(150) NULL,
            accion   VARCHAR(40)  NOT NULL,
            detalle  VARCHAR(500) NULL,
            ip       VARCHAR(45)  NULL,
            KEY ix_portal_auditoria_creado (creado),
            KEY ix_portal_auditoria_accion (accion)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci""", {}),
}


def ahora_utc() -> datetime:
    """Fecha y hora UTC sin tzinfo, que es como se guardan los DATETIME."""
    return datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)


def iniciar_engine(url: str | None = None) -> AsyncEngine:
    global engine
    engine = create_async_engine(url or config.URL_BD, pool_pre_ping=True, pool_recycle=1800,
                                 pool_size=5, max_overflow=5)
    return engine


async def cerrar_engine() -> None:
    global engine
    if engine is not None:
        await engine.dispose()
        engine = None


async def ensure_table(con: AsyncConnection) -> None:
    for tabla, (crear, columnas) in TABLAS.items():
        await con.execute(text(crear))
        existentes = {f[0].lower() for f in await con.execute(text(
            "SELECT COLUMN_NAME FROM information_schema.COLUMNS"
            " WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :t"), {"t": tabla})}
        for columna, definicion in columnas.items():
            if columna not in existentes:
                # Nombres fijos del propio código, nunca de la entrada del usuario.
                await con.execute(text(f"ALTER TABLE {tabla} ADD COLUMN {columna} {definicion}"))


async def preparar_bd() -> None:
    assert engine is not None
    async with engine.begin() as con:
        await ensure_table(con)
