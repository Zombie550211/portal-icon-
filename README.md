# Portal de pagos de Google Ads

Portal web independiente donde los usuarios de la empresa registran los pagos que hacen
a Google Ads con su comprobante PDF, los consultan, los concilian y los exportan. El admin
lleva además una tabla de facturación diaria por cuenta (monto, ventas y puntos).

- **Backend:** FastAPI + MySQL 8.4 (SQLAlchemy asíncrono, SQL escrito a mano con `text()`).
- **Frontend:** HTML, CSS y JS sin framework, en `frontend/`.
- **Despliegue:** nginx → uvicorn (systemd), en una subruta como `empresa.com/portal`.

## Valores que se adaptan a cada empresa

| Qué | Dónde |
|---|---|
| Nombre de la empresa | `EMPRESA` en `.env` |
| Dominio y ruta | `PORTAL_ORIGEN` y `COOKIE_PATH` en `.env`, y `deploy/nginx-portal.conf` |
| Zona horaria del negocio | `ZONA_HORARIA` en `.env` (por defecto `America/El_Salvador`) |
| Cuentas de Google Ads | La tupla `CUENTAS` de `app/cuentas.py` (clave, nombre y color) |
| Colores y logo | Las variables de `:root` en `frontend/css/portal.css` y `frontend/img/` |
| Destino de los respaldos | Las variables de `deploy/respaldo.sh` |

Para añadir una cuenta, agrega una línea a `CUENTAS` y reinicia el servicio: el frontend
la recibe de `GET /api/recibos-google/cuentas`. **Nunca cambies la `clave` de una cuenta
que ya tiene recibos**, porque es lo que está guardado en la BD. Para renombrarla, cambia solo `nombre`.

## Arrancar en local

```bash
cp .env.example .env        # rellena JWT_SECRET, DB_PASSWORD y MYSQL_ROOT_PASSWORD
docker compose up -d --build
docker compose exec app python -m scripts.crear_admin
# → http://localhost:8100
```

Las tablas se crean solas al arrancar (`ensure_table()`). Si una versión nueva añade
columnas, también se añaden solas.

### Datos de prueba

Para ver el portal con contenido sin usar datos reales:

```bash
docker compose exec app python -m scripts.datos_demo
```

Crea los usuarios `demo-admin` y `demo-usuario` (contraseña `demo-portal-2026`), recibos
inventados de los últimos 3 meses con su PDF de ejemplo y la facturación de esos meses.
Se puede repetir sin duplicar nada y **se niega a correr con `PORTAL_ENV=production`**.

## Tests

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
docker compose up -d db
TEST_DB_PASSWORD=<MYSQL_ROOT_PASSWORD> .venv/bin/pytest
```

Los tests de la API usan una base `portal_test` en el MySQL del compose (puerto 3307 del
host) y la crean desde cero cada vez. Para probar el lector con recibos reales, exporta
`PDFS_EJEMPLO=/carpeta/con/pdfs`. Si junto a `recibo.pdf` hay un `recibo.json` con los
valores esperados (`{"monto_centavos": 50000, ...}`), el test los compara.
**No subas recibos reales a git**, porque contienen datos personales.

## Seguridad

- **Sesión:** cookie `portal_token`, que es un JWT HS256 firmado con
  `HMAC-SHA256(JWT_SECRET, "portal-<empresa>")`. Es `HttpOnly` y `SameSite=Lax`, y además
  `Secure` en producción. Dura 12 h y se renueva sola cuando quedan menos de 6 h.
- **Revocación:** en cada petición se lee el usuario de la BD. Al desactivarlo o cambiarle
  la contraseña sube su `version`, y todas sus sesiones dejan de valer.
- **Login:** 8 fallos seguidos bloquean esa cuenta 15 minutos, y slowapi limita además
  los intentos por IP (`LOGIN_LIMITE_IP`). El mensaje de error es siempre el mismo.
- **CSRF:** además de SameSite=Lax, toda petición que no sea GET a `/api/` debe traer un
  `Origin` (o `Referer`) que esté en `PORTAL_ORIGEN`.
- **Cabeceras:** CSP estricta sin scripts inline, `X-Frame-Options: DENY`, `nosniff`, HSTS en
  producción y CORS cerrado a `PORTAL_ORIGEN`.
- **PDF:** se comprueba la cabecera `%PDF-` (la extensión y el content-type no cuentan), con
  un máximo de 10 MB cada uno y 20 por subida. Se guardan en `RECIBOS_DIR` con nombre uuid4 y
  permisos 600, nunca en una carpeta estática, y solo se sirven por la API tras comprobar la sesión.
- **Frontend:** todo dato de la BD o del PDF se pinta con `textContent`. Solo se guarda en
  `sessionStorage` el nombre, el rol y la empresa del usuario, para pintar la barra al
  instante entre páginas; la sesión se comprueba siempre contra la API y se borra al salir.
- **CSV:** lleva BOM para Excel, y a las celdas que empiezan por `= + - @` se les antepone
  una comilla.
- **Auditoría** (`portal_auditoria`): logins correctos, fallidos y bloqueos, subidas,
  exportaciones, conciliaciones y cambios de usuarios.

## Roles

- **admin:** gestiona usuarios (crear, desactivar, cambiar la contraseña y el rol), sube
  recibos, concilia y lleva la facturación. No puede desactivarse a sí mismo, y siempre tiene
  que quedar un admin activo.
- **usuario:** sube, consulta y exporta recibos.

La **conciliación** la hace el admin a mano: una casilla por recibo que guarda quién la
marcó y cuándo.

## API (`/api/recibos-google`)

| Método | Ruta | Uso |
|---|---|---|
| GET | `/cuentas` | Cuentas configuradas |
| GET | `/resumen` | Total del mes en curso (en la zona del negocio), número de recibos y último pago |
| GET | `/?desde&hasta&cuenta&q&limite` | Historial. `q` busca el Billing ID por sus dígitos |
| POST | `/escanear` | Lee un PDF sin guardarlo. Devuelve también `duplicado`, `cuenta_sugerida` y `sha256` |
| POST | `/` | Multipart: `archivos` (1-20) y `detalles` (JSON, un objeto por PDF). Todo o nada |
| GET | `/{id}/pdf[?descargar=true]` | Ver o descargar el PDF |
| GET | `/exportar?…` | CSV del historial filtrado |
| PUT | `/{id}/conciliacion` | `{"conciliado": true}` (solo admin) |

Formato de cada objeto de `detalles`: `{"cuenta": "principal", "fecha_pago": "2026-10-07",
"monto": "500.00", "billing_id": "1234-5678-9012", "metodo_pago": "Visa •••• 4242"}`.

**Facturación** (solo admin): `GET /api/facturacion?mes=AAAA-MM` devuelve el mes, y
`PUT /api/facturacion/AAAA-MM` con `{"dias": [...], "base": "<actualizado leído>"}` lo
reemplaza entero en una transacción. Si otro admin guardó después de `base`, responde 409.

Además: `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/yo`,
`GET /api/portal`, `GET /api/salud` y `/api/usuarios` (solo admin).

## Despliegue en producción

1. En el servidor, crea un usuario de sistema y las carpetas:
   ```bash
   sudo useradd --system --home /srv/portal-pagos portal
   sudo mkdir -p /srv/portal-pagos /srv/portal-pagos-datos/recibos_google
   sudo chown -R portal: /srv/portal-pagos-datos && sudo chmod 700 /srv/portal-pagos-datos
   ```
2. Copia el código a `/srv/portal-pagos`, crea el venv (`python3 -m venv .venv &&
   .venv/bin/pip install -r requirements.txt`) y el `.env` (chmod 600, dueño `portal`) con
   `PORTAL_ENV=production`, `PORTAL_ORIGEN=https://empresa.com`, `COOKIE_PATH=/portal` y
   `RECIBOS_DIR=/srv/portal-pagos-datos/recibos_google`.
3. En MySQL, crea la base y un usuario con permisos solo sobre ella:
   ```sql
   CREATE DATABASE portal_pagos CHARACTER SET utf8mb4;
   CREATE USER 'portal'@'localhost' IDENTIFIED BY '...';
   GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX ON portal_pagos.* TO 'portal'@'localhost';
   ```
4. `sudo cp deploy/portal-pagos.service /etc/systemd/system/ && sudo systemctl enable --now portal-pagos`
5. Copia `deploy/nginx-portal.conf` a `/etc/nginx/snippets/portal-pagos.conf`, inclúyelo en
   el `server` 443 y ejecuta `sudo nginx -t && sudo systemctl reload nginx`.
6. Crea el primer admin: `sudo -u portal .venv/bin/python -m scripts.crear_admin`.

## Respaldos diarios (a este PC)

`deploy/respaldo.sh` se conecta por SSH, hace un `mysqldump --single-transaction` y empaqueta
los PDF en `~/respaldos/portal-pagos/portal-FECHA.tar.gz`. Guarda los últimos 30. Para que
se haga cada día, copia `deploy/respaldo.service` y `deploy/respaldo.timer` a
`~/.config/systemd/user/` (como `portal-respaldo.*`), ajusta las rutas y ejecuta
`systemctl --user enable --now portal-respaldo.timer`. Las instrucciones están dentro de
cada archivo.

Para restaurar: `tar xzf portal-FECHA.tar.gz`, luego `gunzip < bd.sql.gz | mysql portal_pagos`,
y por último copia `recibos_google/` a `RECIBOS_DIR`.
