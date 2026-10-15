"""Tests de la tabla de facturación: guardar el mes, validaciones, conflictos y permisos."""
from __future__ import annotations

from tests.conftest import entrar


def guardar(cliente, mes, dias, base=None):
    return cliente.put(f"/api/facturacion/{mes}", json={"dias": dias, "base": base})


def test_solo_admin(cliente):
    assert cliente.get("/api/facturacion").status_code == 401
    entrar(cliente, "ana")
    assert cliente.get("/api/facturacion").status_code == 403
    assert guardar(cliente, "2026-10", []).status_code == 403


def test_guardar_y_leer_el_mes(cliente, mysql):
    entrar(cliente)
    vacio = cliente.get("/api/facturacion?mes=2026-10").json()
    assert vacio["dias"] == {} and vacio["actualizado"] is None
    assert [c["clave"] for c in vacio["cuentas"]][:2] == ["principal", "secundaria"]

    r = guardar(cliente, "2026-10", [
        {"fecha": "2026-10-01", "cuentas": {"principal": {"monto": "150.50", "ventas": 3},
                                             "marca": {"monto": "", "ventas": 1}}, "puntos": "4.5"},
        {"fecha": "2026-10-02", "cuentas": {"secundaria": {"monto": "80"}}},
        {"fecha": "2026-10-03", "cuentas": {"principal": {"monto": None, "ventas": None}}},
    ])
    assert r.status_code == 200, r.text
    m = cliente.get("/api/facturacion?mes=2026-10").json()
    assert m["dias"] == {
        "2026-10-01": {"cuentas": {"principal": {"monto_centavos": 15050, "ventas": 3},
                                   "marca": {"monto_centavos": None, "ventas": 1}}, "puntos": "4.50"},
        "2026-10-02": {"cuentas": {"secundaria": {"monto_centavos": 8000, "ventas": None}}, "puntos": None},
    }
    assert m["actualizado"] == r.json()["actualizado"] and m["actualizado_por"] == "admin"

    # Guardar de nuevo reemplaza el mes entero: lo que no se envía se borra.
    r = guardar(cliente, "2026-10", [{"fecha": "2026-10-02", "cuentas": {"secundaria": {"monto": "90"}}}],
                base=m["actualizado"])
    assert r.status_code == 200, r.text
    assert list(cliente.get("/api/facturacion?mes=2026-10").json()["dias"]) == ["2026-10-02"]
    # Los otros meses no se tocan.
    with mysql.cursor() as cur:
        cur.execute("SELECT accion FROM portal_auditoria WHERE accion = 'facturacion'")
        assert len(cur.fetchall()) == 2


def test_conflicto_si_otro_guardo_antes(cliente):
    entrar(cliente)
    assert guardar(cliente, "2026-09", [{"fecha": "2026-09-05", "cuentas": {"principal": {"monto": "10"}}}]).status_code == 200
    # Con la versión vieja (base vacía) ya no se puede pisar.
    r = guardar(cliente, "2026-09", [])
    assert r.status_code == 409 and "admin" in r.json()["detail"]


def test_validaciones(cliente):
    entrar(cliente)
    malos = [
        [{"fecha": "2026-11-01", "cuentas": {}}],                                   # otro mes
        [{"fecha": "2026-10-32", "cuentas": {}}],                                   # fecha imposible
        [{"fecha": "2026-10-01"}, {"fecha": "2026-10-01"}],                          # repetida
        [{"fecha": "2026-10-01", "cuentas": {"no-existe": {"monto": "1"}}}],        # cuenta
        [{"fecha": "2026-10-01", "cuentas": {"principal": {"monto": "-5"}}}],       # negativo
        [{"fecha": "2026-10-01", "cuentas": {"principal": {"monto": "1,5"}}}],      # coma
        [{"fecha": "2026-10-01", "cuentas": {"principal": {"ventas": -1}}}],        # ventas
        [{"fecha": "2026-10-01", "puntos": "abc"}],                                  # puntos
    ]
    for dias in malos:
        assert guardar(cliente, "2026-10", dias).status_code == 422, dias
    assert guardar(cliente, "2026-13", []).status_code == 422
    assert cliente.get("/api/facturacion?mes=2026-10").json()["dias"] == {}
