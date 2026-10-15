"""PDF de ejemplo con texto real (Helvetica, WinAnsi), sin dependencias extra.

Imitan el «Payment Receipt» de Google Ads con datos inventados. Los usan los tests y
scripts/datos_demo.py (los tests no entran en la imagen de Docker; los scripts sí).
"""
from __future__ import annotations


def _escapar(linea: str) -> bytes:
    b = linea.encode("cp1252")
    return b.replace(b"\\", b"\\\\").replace(b"(", b"\\(").replace(b")", b"\\)")


def pdf_con_texto(lineas: list[str]) -> bytes:
    contenido = b"BT /F1 11 Tf 14 TL 50 780 Td\n" + b"".join(
        b"(" + _escapar(l) + b") Tj T*\n" for l in lineas) + b"ET"
    objetos = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R"
        b" /Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length " + str(len(contenido)).encode() + b" >>\nstream\n" + contenido + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    ]
    salida = bytearray(b"%PDF-1.4\n")
    offsets = []
    for i, obj in enumerate(objetos, 1):
        offsets.append(len(salida))
        salida += f"{i} 0 obj\n".encode() + obj + b"\nendobj\n"
    xref = len(salida)
    salida += f"xref\n0 {len(objetos) + 1}\n0000000000 65535 f \n".encode()
    salida += b"".join(f"{o:010d} 00000 n \n".encode() for o in offsets)
    salida += f"trailer\n<< /Size {len(objetos) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return bytes(salida)



def recibo_en(fecha="Oct 7, 2026", billing="1234-5678-9012", metodo="Mastercard •••• 1023",
              monto="$500.00", extra: str = "") -> bytes:
    return pdf_con_texto([
        "Payment Receipt", "Google LLC", "1600 Amphitheatre Pkwy", "Mountain View, CA 94043",
        "Tax identification number", "77-0000000", "EMPRESA DE EJEMPLO S.A. DE C.V.",
        f"Payment date {fecha}", f"Billing ID {billing}", f"Payment method {metodo}",
        "Description", f"Payment amount {monto}", extra or "Thank you"])
