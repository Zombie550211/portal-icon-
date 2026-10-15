"""Tests del lector de recibos PDF (no necesitan base de datos)."""
from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from app.recibos_escaner import a_centavos, analizar, escanear
from tests.pdfs import pdf_con_texto, pdf_sin_texto, recibo_en, recibo_es


def test_recibo_en_ingles():
    d = escanear(recibo_en())
    assert d == {"fecha_pago": "2026-10-07", "billing_id": "1234-5678-9012",
                 "metodo_pago": "Mastercard •••• 1023", "monto_centavos": 50000,
                 "con_texto": True, "paginas": 1}


def test_recibo_en_espanol_usa_la_etiqueta_mas_especifica():
    d = escanear(recibo_es())
    assert d["fecha_pago"] == "2026-10-07"
    assert d["billing_id"] == "1234-5678-9012"
    assert d["metodo_pago"] == "Visa •••• 4242"
    # Hay un «Subtotal» de 1.400,00 antes, pero gana «Importe del pago».
    assert d["monto_centavos"] == 150000


def test_fecha_iso_y_monto_usd_detras():
    d = escanear(recibo_en(fecha="2026-03-31", monto="2,345.67 USD"))
    assert d["fecha_pago"] == "2026-03-31"
    assert d["monto_centavos"] == 234567


def test_lo_que_falta_vuelve_como_none():
    d = escanear(pdf_con_texto(["Un documento cualquiera sin datos de pago", "Hola mundo"]))
    assert d["con_texto"] is True
    assert d == {**d, "fecha_pago": None, "billing_id": None, "metodo_pago": None,
                 "monto_centavos": None}


def test_pdf_sin_texto():
    d = escanear(pdf_sin_texto())
    assert d["con_texto"] is False
    assert d["monto_centavos"] is None and d["fecha_pago"] is None


def test_caracteres_de_control_entre_digitos():
    # Algunos PDF separan los puntos de la tarjeta con espacios finos ( ).
    texto = "Payment date Oct 7, 2026\nPayment method Mastercard  • • • • 1023\n"
    from app.recibos_escaner import _RARO
    d = analizar(_RARO.sub(" ", texto))
    assert d["metodo_pago"] == "Mastercard •••• 1023"


def test_fecha_invalida_se_ignora():
    assert analizar("Payment date Feb 30, 2026")["fecha_pago"] is None


@pytest.mark.parametrize("crudo, centavos", [
    ("500", 50000), ("500.00", 50000), ("1,500.00", 150000), ("1.500,00", 150000),
    ("1,500", 150000), ("1.500", 150000), ("1.234.567,89", 123456789),
    ("1,234,567.89", 123456789), ("99,5", 9950), ("0.00", None), ("abc", None), ("1.2.3,4.5", None),
])
def test_a_centavos(crudo, centavos):
    assert a_centavos(crudo) == centavos


# Recibos reales opcionales: PDFS_EJEMPLO=/ruta/a/carpeta. Si junto a recibo.pdf hay un
# recibo.json con los valores esperados, se comparan; si no, se exige que lea todo.
_DIR = os.environ.get("PDFS_EJEMPLO")
_REALES = sorted(Path(_DIR).glob("*.pdf")) if _DIR else []


@pytest.mark.skipif(not _REALES, reason="Define PDFS_EJEMPLO con recibos reales para probarlos")
@pytest.mark.parametrize("ruta", _REALES, ids=lambda p: p.name)
def test_recibos_reales(ruta: Path):
    d = escanear(ruta.read_bytes())
    esperado = ruta.with_suffix(".json")
    if esperado.exists():
        for clave, valor in json.loads(esperado.read_text()).items():
            assert d[clave] == valor, clave
    else:
        assert d["con_texto"]
        assert all(d[c] for c in ("fecha_pago", "billing_id", "metodo_pago", "monto_centavos")), d
