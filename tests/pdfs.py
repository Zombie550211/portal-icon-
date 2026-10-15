"""PDF de prueba para los tests (el generador vive en scripts/pdf_ejemplo.py)."""
from __future__ import annotations

from scripts.pdf_ejemplo import pdf_con_texto, recibo_en  # noqa: F401  (los tests los importan de aquí)


def pdf_sin_texto() -> bytes:
    """Una página vacía: como un recibo escaneado con cámara (solo imagen)."""
    return pdf_con_texto([])


def recibo_es(fecha="7 de octubre de 2026", billing="1234-5678-9012",
              metodo="Visa •••• 4242", monto="US$ 1.500,00") -> bytes:
    return pdf_con_texto([
        "Recibo de pago", "Google LLC", f"Fecha de pago: {fecha}",
        f"ID de facturación: {billing}", f"Método de pago: {metodo}",
        "Subtotal US$ 1.400,00", f"Importe del pago {monto}", f"Total {monto}"])
