"""Tests de la API contra MySQL: sesión, subida, duplicados, exportación y permisos."""
from __future__ import annotations

import csv
import io
import json
import time

import jwt
import pytest

from app import config
from tests.conftest import PASSWORD, entrar
from tests.pdfs import recibo_en, recibo_es


def subir(cliente, pdfs: list[tuple[str, bytes]], detalles: list[dict]):
    return cliente.post("/api/recibos-google", data={"detalles": json.dumps(detalles)},
                        files=[("archivos", (n, b, "application/pdf")) for n, b in pdfs])


def detalle(**cambios):
    return {"cuenta": "principal", "fecha_pago": "2026-10-07", "monto": "500.00",
            "billing_id": "1234-5678-9012", "metodo_pago": "Mastercard •••• 1023", **cambios}


def archivos_guardados():
    return sorted(config.RECIBOS_DIR.glob("*.pdf"))


def token_de(cliente):
    return cliente.cookies.get(config.COOKIE_SESION)


# ---------- sesión ----------
def test_sin_sesion_no_entra(cliente):
    assert cliente.get("/api/recibos-google").status_code == 401
    assert cliente.get("/api/auth/yo").status_code == 401


def test_login_y_cookie(cliente):
    r = entrar(cliente)
    cookie = r.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=lax" in cookie
    yo = cliente.get("/api/auth/yo").json()
    assert yo["username"] == "admin" and yo["rol"] == "admin"


def test_mismo_error_exista_o_no_el_usuario(cliente):
    a = cliente.post("/api/auth/login", json={"username": "admin", "password": "mala-clave-000"})
    b = cliente.post("/api/auth/login", json={"username": "noexiste", "password": "mala-clave-000"})
    assert a.status_code == b.status_code == 401
    assert a.json() == b.json()


def test_bloqueo_tras_8_fallos(cliente):
    for _ in range(config.LOGIN_MAX_FALLOS):
        assert cliente.post("/api/auth/login",
                            json={"username": "ana", "password": "mala-clave-000"}).status_code == 401
    # Bloqueada: ni con la contraseña correcta.
    r = cliente.post("/api/auth/login", json={"username": "ana", "password": PASSWORD})
    assert r.status_code == 401
    # El admin sí puede entrar: el bloqueo es por cuenta.
    entrar(cliente, "admin")


def test_sesion_caducada_no_entra(cliente):
    entrar(cliente)
    datos = jwt.decode(token_de(cliente), config.CLAVE_JWT, algorithms=["HS256"])
    viejo = jwt.encode({**datos, "iat": int(time.time()) - 50000, "exp": int(time.time()) - 10},
                       config.CLAVE_JWT, algorithm="HS256")
    cliente.cookies.clear()
    cliente.cookies.set(config.COOKIE_SESION, viejo)
    assert cliente.get("/api/auth/yo").status_code == 401


def test_token_firmado_con_otra_clave_no_entra(cliente):
    falso = jwt.encode({"sub": "1", "ver": 1, "iat": int(time.time()), "exp": int(time.time()) + 3600},
                       "x" * 48, algorithm="HS256")  # JWT_SECRET sin derivar
    cliente.cookies.set(config.COOKIE_SESION, falso)
    assert cliente.get("/api/auth/yo").status_code == 401


def test_renueva_la_sesion_cuando_quedan_menos_de_6_horas(cliente):
    entrar(cliente)
    datos = jwt.decode(token_de(cliente), config.CLAVE_JWT, algorithms=["HS256"])
    casi = jwt.encode({**datos, "exp": int(time.time()) + 3600}, config.CLAVE_JWT, algorithm="HS256")
    cliente.cookies.clear()
    cliente.cookies.set(config.COOKIE_SESION, casi)
    r = cliente.get("/api/auth/yo")
    assert r.status_code == 200 and config.COOKIE_SESION in r.headers.get("set-cookie", "")


def _id_de(cliente, username):
    return next(u["id"] for u in cliente.get("/api/usuarios").json() if u["username"] == username)


def test_usuario_desactivado_pierde_la_sesion(cliente):
    entrar(cliente, "ana")
    token_ana = token_de(cliente)
    cliente.cookies.clear()
    entrar(cliente, "admin")
    assert cliente.patch(f"/api/usuarios/{_id_de(cliente, 'ana')}", json={"activo": False}).status_code == 200

    cliente.cookies.clear()
    cliente.cookies.set(config.COOKIE_SESION, token_ana)
    assert cliente.get("/api/auth/yo").status_code == 401
    cliente.cookies.clear()
    r = cliente.post("/api/auth/login", json={"username": "ana", "password": PASSWORD})
    assert r.status_code == 401


def test_cambio_de_password_cierra_las_sesiones(cliente):
    entrar(cliente, "ana")
    token_ana = token_de(cliente)
    cliente.cookies.clear()
    entrar(cliente, "admin")
    r = cliente.put(f"/api/usuarios/{_id_de(cliente, 'ana')}/password", json={"password": "otra-clave-456"})
    assert r.status_code == 200
    cliente.cookies.clear()
    cliente.cookies.set(config.COOKIE_SESION, token_ana)
    assert cliente.get("/api/auth/yo").status_code == 401
    cliente.cookies.clear()
    entrar(cliente, "ana", "otra-clave-456")


def test_usuario_normal_no_gestiona_usuarios_ni_concilia(cliente):
    entrar(cliente, "ana")
    assert cliente.get("/api/usuarios").status_code == 403
    assert cliente.post("/api/usuarios", json={"username": "pepe", "nombre": "Pepe",
                                               "password": "clave-larga-1"}).status_code == 403
    assert cliente.put("/api/recibos-google/1/conciliacion", json={"conciliado": True}).status_code == 403


def test_no_queda_sin_admins(cliente):
    entrar(cliente)
    yo = _id_de(cliente, "admin")
    assert cliente.patch(f"/api/usuarios/{yo}", json={"activo": False}).status_code == 409
    assert cliente.patch(f"/api/usuarios/{yo}", json={"rol": "usuario"}).status_code == 409


def test_crear_usuario_y_auditoria(cliente, mysql):
    entrar(cliente)
    r = cliente.post("/api/usuarios", json={"username": "luis", "nombre": "Luis",
                                            "password": "clave-larga-1", "rol": "usuario"})
    assert r.status_code == 201
    assert cliente.post("/api/usuarios", json={"username": "luis", "nombre": "Otro",
                                               "password": "clave-larga-1"}).status_code == 409
    assert cliente.post("/api/usuarios", json={"username": "corta", "nombre": "C",
                                               "password": "corta"}).status_code == 422
    with mysql.cursor() as c:
        c.execute("SELECT accion FROM portal_auditoria ORDER BY id")
        acciones = [f[0] for f in c.fetchall()]
    assert acciones == ["login", "usuario_creado"]


def test_peticion_sin_origin_se_rechaza(cliente):
    entrar(cliente)
    r = cliente.post("/api/auth/logout", headers={"Origin": "https://malo.example"})
    assert r.status_code == 403
    del cliente.headers["Origin"]
    assert cliente.post("/api/auth/logout").status_code == 403


def test_cabeceras_de_seguridad(cliente):
    r = cliente.get("/login.html")
    assert "script-src 'self'" in r.headers["content-security-policy"]
    assert r.headers["x-frame-options"] == "DENY"
    assert r.headers["x-content-type-options"] == "nosniff"


# ---------- recibos ----------
def test_cuentas(cliente):
    entrar(cliente, "ana")
    cuentas = cliente.get("/api/recibos-google/cuentas").json()
    assert cuentas[0] == {"clave": "principal", "nombre": "Cuenta principal", "color": "#2a78d6"}


def test_escanear_sugiere_cuenta_y_marca_duplicado(cliente):
    entrar(cliente, "ana")
    pdf = recibo_en()
    r = cliente.post("/api/recibos-google/escanear", files={"archivo": ("r.pdf", pdf, "application/pdf")})
    d = r.json()
    assert d["monto_centavos"] == 50000 and d["duplicado"] is False and d["cuenta_sugerida"] is None
    assert archivos_guardados() == []  # escanear no guarda nada

    assert subir(cliente, [("r.pdf", pdf)], [detalle(cuenta="lineas")]).status_code == 201
    otro = recibo_en(monto="$20.00")  # mismo Billing ID, otro PDF
    d = cliente.post("/api/recibos-google/escanear", files={"archivo": ("o.pdf", otro, "application/pdf")}).json()
    assert d["duplicado"] is False and d["cuenta_sugerida"] == "lineas"
    d = cliente.post("/api/recibos-google/escanear", files={"archivo": ("r.pdf", pdf, "application/pdf")}).json()
    assert d["duplicado"] is True


def test_subir_tres_y_listar_en_orden(cliente):
    entrar(cliente, "ana")
    pdfs = [(f"r{i}.pdf", recibo_en(monto=f"${i}00.00")) for i in (1, 2, 3)]
    r = subir(cliente, pdfs, [detalle(cuenta="lineas", monto="100.00"),
                              detalle(cuenta="principal", monto="200.5"),
                              detalle(cuenta="principal", fecha_pago="2026-10-01", monto="300")])
    assert r.status_code == 201, r.text
    assert len(archivos_guardados()) == 3
    filas = cliente.get("/api/recibos-google").json()
    # Fecha descendente y, dentro de la fecha, el orden de las cuentas (principal antes que lineas).
    assert [(f["fecha_pago"], f["cuenta"], f["monto_centavos"]) for f in filas] == [
        ("2026-10-07", "principal", 20050), ("2026-10-07", "lineas", 10000),
        ("2026-10-01", "principal", 30000)]
    assert filas[0]["subido_por"] == "ana"


def test_mismo_pdf_dos_veces_en_la_subida_409(cliente):
    entrar(cliente, "ana")
    pdf = recibo_en()
    r = subir(cliente, [("a.pdf", pdf), ("b.pdf", pdf)], [detalle(), detalle()])
    assert r.status_code == 409
    assert archivos_guardados() == []


def test_pdf_ya_registrado_409_y_no_deja_archivos(cliente):
    entrar(cliente, "ana")
    assert subir(cliente, [("a.pdf", recibo_en())], [detalle()]).status_code == 201
    r = subir(cliente, [("nuevo.pdf", recibo_es()), ("a-otra-vez.pdf", recibo_en())],
              [detalle(), detalle()])
    assert r.status_code == 409
    assert len(archivos_guardados()) == 1
    assert len(cliente.get("/api/recibos-google").json()) == 1


def test_carrera_de_duplicado_borra_los_archivos(cliente, monkeypatch):
    """Si el sha256 entra entre la comprobación y el INSERT, salta IntegrityError → 409."""
    from app.routers import recibos
    entrar(cliente, "ana")
    assert subir(cliente, [("a.pdf", recibo_en())], [detalle()]).status_code == 201
    # La comprobación previa deja de encontrar nada: solo queda la UNIQUE de la BD.
    real_text = recibos.text
    monkeypatch.setattr(recibos, "text", lambda s: real_text(
        s.replace("WHERE sha256 IN :shas", "WHERE 1 = 0 AND sha256 IN :shas")))
    r = subir(cliente, [("b.pdf", recibo_es()), ("a.pdf", recibo_en())], [detalle(), detalle()])
    assert r.status_code == 409
    assert "como" not in r.json()["detail"]  # vino de la UNIQUE, no de la comprobación previa
    assert len(archivos_guardados()) == 1


@pytest.mark.parametrize("cambio, codigo", [
    ({"cuenta": "inventada"}, 422),
    ({"fecha_pago": "07/10/2026"}, 422),
    ({"fecha_pago": ""}, 422),
    ({"monto": "0"}, 422),
    ({"monto": "-5"}, 422),
    ({"monto": "12.345"}, 422),
    ({"monto": "abc"}, 422),
    ({"billing_id": "123456789012"}, 422),
    ({"billing_id": "1234-5678-901X"}, 422),
])
def test_validaciones_todo_o_nada(cliente, cambio, codigo):
    entrar(cliente, "ana")
    # El primero es válido; el segundo no → no se guarda ninguno.
    r = subir(cliente, [("ok.pdf", recibo_en()), ("malo.pdf", recibo_es())], [detalle(), detalle(**cambio)])
    assert r.status_code == codigo, r.text
    assert archivos_guardados() == []
    assert cliente.get("/api/recibos-google").json() == []


def test_billing_vacio_se_acepta(cliente):
    entrar(cliente, "ana")
    assert subir(cliente, [("a.pdf", recibo_en())], [detalle(billing_id="", metodo_pago="")]).status_code == 201


def test_no_pdf_por_contenido_aunque_diga_pdf(cliente):
    entrar(cliente, "ana")
    r = subir(cliente, [("factura.pdf", b"<html>no soy un pdf</html>")], [detalle()])
    assert r.status_code == 415


def test_pdf_de_mas_de_10_mb(cliente):
    entrar(cliente, "ana")
    grande = recibo_en() + b"%" * (config.MAX_PDF_BYTES + 1)
    assert subir(cliente, [("grande.pdf", grande)], [detalle()]).status_code == 413


def test_mas_de_20_pdf(cliente):
    entrar(cliente, "ana")
    pdfs = [(f"{i}.pdf", recibo_en(extra=str(i))) for i in range(21)]
    assert subir(cliente, pdfs, [detalle()] * 21).status_code == 422


def test_detalles_no_cuadran(cliente):
    entrar(cliente, "ana")
    assert subir(cliente, [("a.pdf", recibo_en())], [detalle(), detalle()]).status_code == 422
    r = cliente.post("/api/recibos-google", data={"detalles": "no-json"},
                     files=[("archivos", ("a.pdf", recibo_en(), "application/pdf"))])
    assert r.status_code == 422


def test_filtros_y_busqueda_por_billing(cliente):
    entrar(cliente, "ana")
    subir(cliente, [("a.pdf", recibo_en()), ("b.pdf", recibo_es())],
          [detalle(billing_id="1111-2222-3333"), detalle(billing_id="4444-5555-6666", cuenta="marca",
                                                         fecha_pago="2026-09-15")])
    assert len(cliente.get("/api/recibos-google?q=222233").json()) == 1
    assert len(cliente.get("/api/recibos-google?q=2222-3333").json()) == 1
    assert cliente.get("/api/recibos-google?q=0000").json() == []
    assert [f["cuenta"] for f in cliente.get("/api/recibos-google?cuenta=marca").json()] == ["marca"]
    assert len(cliente.get("/api/recibos-google?desde=2026-10-01&hasta=2026-10-31").json()) == 1
    assert cliente.get("/api/recibos-google?desde=ayer").status_code == 422


def test_ver_y_descargar_pdf(cliente):
    entrar(cliente, "ana")
    pdf = recibo_en()
    subir(cliente, [("Recibo <oct>.pdf", pdf)], [detalle()])
    rid = cliente.get("/api/recibos-google").json()[0]["id"]
    r = cliente.get(f"/api/recibos-google/{rid}/pdf")
    assert r.status_code == 200 and r.content == pdf
    assert r.headers["cache-control"] == "private, no-store"
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["content-disposition"].startswith("inline")
    r = cliente.get(f"/api/recibos-google/{rid}/pdf?descargar=true")
    assert r.headers["content-disposition"].startswith("attachment")
    assert "<" not in r.headers["content-disposition"]
    cliente.cookies.clear()
    assert cliente.get(f"/api/recibos-google/{rid}/pdf").status_code == 401


def test_exportar_csv_protege_formulas(cliente, mysql):
    entrar(cliente, "ana")
    subir(cliente, [("=HYPERLINK(1).pdf", recibo_en())], [detalle(metodo_pago="=cmd|' /C calc'!A0")])
    r = cliente.get("/api/recibos-google/exportar")
    assert r.status_code == 200
    assert r.content.startswith(b"\xef\xbb\xbf")
    filas = list(csv.reader(io.StringIO(r.content.decode("utf-8-sig"))))
    assert filas[1][3] == "500.00"
    assert filas[1][4].startswith("'=")
    assert not filas[1][5].startswith("=")
    with mysql.cursor() as c:
        c.execute("SELECT COUNT(*) FROM portal_auditoria WHERE accion = 'exportacion'")
        assert c.fetchone()[0] == 1


def test_resumen(cliente):
    from app.routers.recibos import hoy
    entrar(cliente, "ana")
    h = hoy().isoformat()
    subir(cliente, [("a.pdf", recibo_en()), ("b.pdf", recibo_es())],
          [detalle(fecha_pago=h, monto="10.50"), detalle(fecha_pago="2020-01-01", monto="99")])
    r = cliente.get("/api/recibos-google/resumen").json()
    assert r["total_mes_centavos"] == 1050 and r["recibos"] == 2 and r["ultimo_pago"] == h


def test_panel_de_inicio(cliente):
    entrar(cliente, "admin")
    subir(cliente, [("a.pdf", recibo_en()), ("b.pdf", recibo_es()), ("c.pdf", recibo_en(extra="c"))],
          [detalle(fecha_pago="2026-10-03", monto="100", cuenta="lineas"),
           detalle(fecha_pago="2026-10-07", monto="300.50", billing_id=""),
           detalle(fecha_pago="2026-09-20", monto="50")])
    rid = next(f["id"] for f in cliente.get("/api/recibos-google").json() if f["monto_centavos"] == 30050)
    cliente.put(f"/api/recibos-google/{rid}/conciliacion", json={"conciliado": True})

    p = cliente.get("/api/recibos-google/panel?mes=2026-10").json()
    assert (p["total_centavos"], p["recibos"], p["dias_con_pagos"]) == (40050, 2, 2)
    assert p["promedio_centavos"] == 20025 and p["total_mes_anterior_centavos"] == 5000
    assert (p["primer_pago"], p["ultimo_pago"]) == ("2026-10-03", "2026-10-07")
    assert p["conciliacion"] == {"conciliado_centavos": 30050, "conciliado_recibos": 1,
                                 "pendiente_centavos": 10000, "pendiente_recibos": 1}
    assert [c["cuenta"] for c in p["por_cuenta"]] == ["principal", "lineas"]
    assert p["ultimo_dia"] == {"fecha": "2026-10-07", "total_centavos": 30050, "recibos": 1, "cuentas": 1}
    assert p["revision"]["sin_billing"] == 1
    assert p["por_dia"] == [{"fecha": "2026-10-03", "total_centavos": 10000, "recibos": 1},
                            {"fecha": "2026-10-07", "total_centavos": 30050, "recibos": 1}]
    assert p["mes_anterior"] == "2026-09"
    assert p["por_dia_anterior"] == [{"fecha": "2026-09-20", "total_centavos": 5000}]
    assert {"2026-10", "2026-09"} <= set(p["meses"])
    vacio = cliente.get("/api/recibos-google/panel?mes=2020-02").json()
    assert vacio["recibos"] == 0 and vacio["ultimo_dia"] is None and vacio["promedio_centavos"] == 0
    assert cliente.get("/api/recibos-google/panel?mes=2026-13").status_code == 422


def test_conciliacion_por_admin(cliente):
    entrar(cliente, "ana")
    subir(cliente, [("a.pdf", recibo_en())], [detalle()])
    rid = cliente.get("/api/recibos-google").json()[0]["id"]
    cliente.cookies.clear()
    entrar(cliente, "admin")
    assert cliente.put(f"/api/recibos-google/{rid}/conciliacion", json={"conciliado": True}).status_code == 200
    f = cliente.get("/api/recibos-google").json()[0]
    assert f["conciliado"] is True and f["conciliado_por"] == "admin" and f["conciliado_en"]
    assert cliente.put("/api/recibos-google/99999/conciliacion", json={"conciliado": True}).status_code == 404
