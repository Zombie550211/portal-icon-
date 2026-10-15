"""Configuración de los tests.

Los tests de API usan un MySQL de verdad (el del docker compose sirve):
    docker compose up -d db
    pytest
Se conectan a TEST_DB_HOST:TEST_DB_PORT (por defecto 127.0.0.1:3307) con root y crean
la base `portal_test` desde cero. Si no hay MySQL, esos tests se saltan.
"""
from __future__ import annotations

import os
import shutil
import tempfile
from pathlib import Path

import pytest

_TMP = Path(tempfile.mkdtemp(prefix="portal-test-"))
_DB = {
    "host": os.environ.get("TEST_DB_HOST", "127.0.0.1"),
    "port": int(os.environ.get("TEST_DB_PORT", "3307")),
    "user": os.environ.get("TEST_DB_USER", "root"),
    "password": os.environ.get("TEST_DB_PASSWORD", os.environ.get("MYSQL_ROOT_PASSWORD", "")),
}
os.environ.update({
    "PORTAL_ENV": "local", "EMPRESA": "Empresa de Prueba", "JWT_SECRET": "x" * 48,
    "PORTAL_ORIGEN": "http://testserver", "ZONA_HORARIA": "America/El_Salvador",
    "DB_HOST": _DB["host"], "DB_PORT": str(_DB["port"]), "DB_USER": _DB["user"],
    "DB_PASSWORD": _DB["password"], "DB_NAME": "portal_test",
    "RECIBOS_DIR": str(_TMP / "recibos"), "LOGIN_LIMITE_IP": "1000/minute",
})
os.environ.pop("DATABASE_URL", None)

PASSWORD = "clave-segura-123"


def pytest_sessionfinish(session, exitstatus):
    shutil.rmtree(_TMP, ignore_errors=True)


@pytest.fixture(scope="session")
def mysql():
    pymysql = pytest.importorskip("pymysql")
    try:
        con = pymysql.connect(**_DB, autocommit=True, connect_timeout=3)
    except pymysql.err.OperationalError as e:
        pytest.skip(f"No hay MySQL de pruebas en {_DB['host']}:{_DB['port']} ({e})")
    with con.cursor() as c:
        c.execute("DROP DATABASE IF EXISTS portal_test")
        c.execute("CREATE DATABASE portal_test CHARACTER SET utf8mb4")
        c.execute("USE portal_test")
    yield con
    con.close()


@pytest.fixture(scope="session")
def hash_prueba():
    from app.seguridad import hash_password
    return hash_password(PASSWORD)


@pytest.fixture
def cliente(mysql, hash_prueba):
    from fastapi.testclient import TestClient

    from app import config
    from app.main import app

    with TestClient(app, headers={"Origin": "http://testserver"}) as c:  # arranca y crea tablas
        with mysql.cursor() as cur:
            for t in ("recibos_google", "facturacion_cuentas", "facturacion_puntos", "portal_auditoria", "portal_users"):
                cur.execute(f"DELETE FROM {t}")
            cur.executemany(
                "INSERT INTO portal_users (username, nombre, password_hash, rol, activo, version,"
                " creado, creado_por) VALUES (%s, %s, %s, %s, 1, 1, UTC_TIMESTAMP(), 'tests')",
                [("admin", "Admin", hash_prueba, "admin"), ("ana", "Ana", hash_prueba, "usuario")])
        shutil.rmtree(config.RECIBOS_DIR, ignore_errors=True)
        config.RECIBOS_DIR.mkdir(parents=True)
        yield c


def entrar(cliente, username="admin", password=PASSWORD):
    r = cliente.post("/api/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return r
