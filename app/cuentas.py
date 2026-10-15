"""Cuentas de Google Ads de la empresa: el único sitio donde se definen.

El frontend las pide a GET /api/recibos-google/cuentas, así que para añadir una
basta con añadir una línea aquí y reiniciar el servicio.

- `clave`: lo que se guarda en recibos_google.cuenta (máx. 40 caracteres). NO se
  cambia nunca: si una cuenta se renombra, solo cambia `nombre`.
- `nombre`: lo que ve el usuario.
- `color`: color de la etiqueta, en hexadecimal.

El orden de la tupla es el orden en que salen las cuentas dentro de cada fecha.
"""
from __future__ import annotations

from typing import NamedTuple


class Cuenta(NamedTuple):
    clave: str
    nombre: str
    color: str


# Colores validados para distinguirse entre sí (también con daltonismo), en este orden:
#   #2a78d6 azul · #eb6834 naranja · #1baf7a aqua · #eda100 amarillo ·
#   #e87ba4 magenta · #008300 verde · #6250d6 violeta · #e34948 rojo
# Asígnalos en ese orden; no inventes tonos nuevos (dos azules parecidos no se distinguen en la dona).

# Sustituir por la lista de cuentas reales de la empresa ({{LISTA_CUENTAS}}).
CUENTAS: tuple[Cuenta, ...] = (
    Cuenta("principal", "Cuenta principal", "#2a78d6"),
    Cuenta("secundaria", "Cuenta secundaria", "#eb6834"),
    Cuenta("lineas", "Líneas", "#1baf7a"),
    Cuenta("marca", "Marca", "#eda100"),
)

POR_CLAVE = {c.clave: c for c in CUENTAS}
assert len(POR_CLAVE) == len(CUENTAS), "Hay claves de cuenta repetidas"
assert all(0 < len(c.clave) <= 40 for c in CUENTAS), "La clave debe tener 1-40 caracteres"
