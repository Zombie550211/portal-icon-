"""Lector de recibos PDF de Google Ads (pypdf).

Extrae el texto de las primeras 20 páginas y busca, por etiqueta y en inglés o
español, la fecha de pago, el Billing ID, el método de pago y el monto. Lo que no
encuentre vuelve como None para que el usuario lo complete a mano.

Un PDF escaneado como imagen no tiene texto: se devuelve `con_texto=False`.
Los montos salen en centavos enteros (Decimal, nunca float).
"""
from __future__ import annotations

import io
import re
from datetime import date
from decimal import Decimal, InvalidOperation

from pypdf import PdfReader

MAX_PAGINAS = 20

MESES = {
    "jan": 1, "january": 1, "ene": 1, "enero": 1,
    "feb": 2, "february": 2, "febrero": 2,
    "mar": 3, "march": 3, "marzo": 3,
    "apr": 4, "april": 4, "abr": 4, "abril": 4,
    "may": 5, "mayo": 5,
    "jun": 6, "june": 6, "junio": 6,
    "jul": 7, "july": 7, "julio": 7,
    "aug": 8, "august": 8, "ago": 8, "agosto": 8,
    "sep": 9, "sept": 9, "september": 9, "set": 9, "septiembre": 9, "setiembre": 9,
    "oct": 10, "october": 10, "octubre": 10,
    "nov": 11, "november": 11, "noviembre": 11,
    "dec": 12, "december": 12, "dic": 12, "diciembre": 12,
}

# Entre la etiqueta y el valor: separadores y, como mucho, el resto de una línea.
_HUECO = r"[\s:\-–]{0,4}(?:[^\n]{0,40}\n)??\s*"

ETIQUETAS_FECHA = r"(?:payment date|date paid|fecha (?:del? )?pago|fecha de cobro)"
ETIQUETAS_BILLING = r"(?:billing id|id\.? de facturaci[oó]n)"
ETIQUETAS_METODO = r"(?:payment method|m[eé]todo de pago|forma de pago|medio de pago)"
# De la más específica a la más general: se prueba en este orden.
ETIQUETAS_MONTO = (
    r"payment amount", r"amount paid", r"importe del pago", r"monto del pago",
    r"importe pagado", r"monto pagado", r"total paid", r"total pagado",
    r"total amount", r"importe total", r"monto total", r"amount", r"importe",
    r"monto", r"total",
)

_FECHA_TEXTO_EN = re.compile(r"\b([a-záéíóú]{3,10})\.?\s+(\d{1,2}),?\s+(\d{4})\b", re.I)
_FECHA_TEXTO_ES = re.compile(
    r"\b(\d{1,2})\s+(?:de\s+)?([a-záéíóú]{3,10})\.?,?\s+(?:de\s+)?(\d{4})\b", re.I)
_FECHA_ISO = re.compile(r"\b(\d{4})-(\d{2})-(\d{2})\b")
_DINERO = re.compile(
    r"(?:US\$|USD|\$)\s*(\d[\d.,]*)|(\d[\d.,]*)\s*(?:USD|US\$)", re.I)
_TARJETA = re.compile(
    r"(visa|mastercard|master card|american express|amex|discover|diners(?: club)?)"
    r"[^\w\n]{0,24}(\d{4})\b", re.I)
_BILLING = r"(\d{4}-\d{4}-\d{4})\b"
# Caracteres de control y espacios especiales que algunos PDF meten entre dígitos.
_RARO = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u00a0\u2000-\u200b\u202f\u205f\u3000\ufeff]")


def _vacio() -> dict:
    return {"fecha_pago": None, "billing_id": None, "metodo_pago": None, "monto_centavos": None}


def extraer_texto(contenido: bytes) -> tuple[str, int]:
    """Texto normalizado de las primeras MAX_PAGINAS páginas y el total de páginas."""
    lector = PdfReader(io.BytesIO(contenido))
    partes = [(p.extract_text() or "") for p in lector.pages[:MAX_PAGINAS]]
    texto = _RARO.sub(" ", "\n".join(partes))
    return re.sub(r"[ \t]+", " ", texto), len(lector.pages)


def _fecha_de(s: str) -> str | None:
    for patron, orden in ((_FECHA_TEXTO_EN, "mda"), (_FECHA_TEXTO_ES, "dma")):
        for m in patron.finditer(s):
            g = m.groups()
            mes_txt, dia, anio = (g[0], g[1], g[2]) if orden == "mda" else (g[1], g[0], g[2])
            mes = MESES.get(mes_txt.lower())
            if not mes:
                continue
            try:
                return date(int(anio), mes, int(dia)).isoformat()
            except ValueError:
                continue
    for m in _FECHA_ISO.finditer(s):
        try:
            return date(int(m[1]), int(m[2]), int(m[3])).isoformat()
        except ValueError:
            continue
    return None


def a_centavos(crudo: str) -> int | None:
    """'1,500.00', '1.500,00', '1,500', '500' o '99.5' → centavos. None si no es válido."""
    crudo = crudo.strip().rstrip(".,")
    if not crudo:
        return None
    ultima_coma, ultimo_punto = crudo.rfind(","), crudo.rfind(".")
    if ultima_coma >= 0 and ultimo_punto >= 0:
        # Hay de los dos: el que va último es el decimal.
        decimal_sep = "," if ultima_coma > ultimo_punto else "."
    elif ultima_coma >= 0 or ultimo_punto >= 0:
        sep = "," if ultima_coma >= 0 else "."
        grupos = crudo.split(sep)
        # "1,500" o "1.500.000": grupos de 3 dígitos → separador de miles.
        es_miles = len(grupos) > 2 or (len(grupos) == 2 and len(grupos[1]) == 3)
        decimal_sep = None if es_miles else sep
    else:
        decimal_sep = None

    if decimal_sep is None:
        normal = crudo.replace(",", "").replace(".", "")
    else:
        miles_sep = "." if decimal_sep == "," else ","
        normal = crudo.replace(miles_sep, "").replace(decimal_sep, ".")
    if not re.fullmatch(r"\d+(?:\.\d{1,2})?", normal):
        return None
    try:
        centavos = int((Decimal(normal) * 100).to_integral_value())
    except InvalidOperation:
        return None
    return centavos if centavos > 0 else None


def _monto_de(s: str) -> int | None:
    for m in _DINERO.finditer(s):
        centavos = a_centavos(m[1] or m[2])
        if centavos:
            return centavos
    return None


def _marca(txt: str) -> str:
    t = txt.lower()
    if t in ("amex", "american express"):
        return "American Express"
    if t.startswith("master"):
        return "Mastercard"
    if t.startswith("diners"):
        return "Diners Club"
    return txt.capitalize()


def analizar(texto: str) -> dict:
    datos = _vacio()

    # Fecha: la que sigue a su etiqueta; si no hay etiqueta, la primera del documento.
    for m in re.finditer(ETIQUETAS_FECHA, texto, re.I):
        if fecha := _fecha_de(texto[m.end(): m.end() + 80]):
            datos["fecha_pago"] = fecha
            break
    else:
        datos["fecha_pago"] = _fecha_de(texto)

    if m := re.search(ETIQUETAS_BILLING + _HUECO + _BILLING, texto, re.I):
        datos["billing_id"] = m[1]

    for m in re.finditer(ETIQUETAS_METODO, texto, re.I):
        if t := _TARJETA.search(texto[m.end(): m.end() + 120]):
            datos["metodo_pago"] = f"{_marca(t[1])} •••• {t[2]}"
            break
    else:
        if t := _TARJETA.search(texto):
            datos["metodo_pago"] = f"{_marca(t[1])} •••• {t[2]}"

    for etiqueta in ETIQUETAS_MONTO:
        for m in re.finditer(r"\b" + etiqueta + r"\b", texto, re.I):
            if centavos := _monto_de(texto[m.end(): m.end() + 60]):
                datos["monto_centavos"] = centavos
                break
        if datos["monto_centavos"]:
            break
    else:
        datos["monto_centavos"] = _monto_de(texto)

    return datos


def escanear(contenido: bytes) -> dict:
    """Lee el PDF y devuelve los datos encontrados, `con_texto` y `paginas`."""
    texto, paginas = extraer_texto(contenido)
    con_texto = len(texto.strip()) >= 20
    datos = analizar(texto) if con_texto else _vacio()
    datos["con_texto"] = con_texto
    datos["paginas"] = paginas
    return datos
