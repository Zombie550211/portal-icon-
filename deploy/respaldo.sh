#!/usr/bin/env bash
# Respaldo diario a ESTE PC: trae por SSH un volcado de la BD y los PDF del servidor.
# Guarda los últimos 30. Para que corra solo cada día, ver deploy/respaldo.timer.
#
# Uso: bash deploy/respaldo.sh [carpeta destino]
#
# En el servidor hace falta ~/.my-portal.cnf (chmod 600), con un usuario de solo lectura:
#   [client]
#   user=portal_respaldo
#   password=...
#   host=127.0.0.1
# (GRANT SELECT, SHOW VIEW, TRIGGER, LOCK TABLES ON portal_pagos.* TO 'portal_respaldo'@'localhost';)
set -euo pipefail

SERVIDOR="${PORTAL_SSH:?Define PORTAL_SSH, p. ej. ubuntu@1.2.3.4}"
SSH_KEY="${PORTAL_SSH_KEY:-$HOME/.ssh/id_ed25519}"
BD="${PORTAL_BD:-portal_pagos}"
RECIBOS="${PORTAL_RECIBOS_DIR:-/srv/portal-pagos-datos/recibos_google}"
DESTINO="${1:-$HOME/respaldos/portal-pagos}"
FECHA="$(date +%Y%m%d-%H%M)"
ARCHIVO="$DESTINO/portal-$FECHA.tar.gz"

mkdir -p "$DESTINO"
chmod 700 "$DESTINO"
umask 077

# --single-transaction: volcado coherente sin bloquear el portal (InnoDB).
ssh -o ConnectTimeout=20 -o BatchMode=yes -i "$SSH_KEY" "$SERVIDOR" "set -euo pipefail
  TMP=\$(mktemp -d); trap 'rm -rf \"\$TMP\"' EXIT
  mysqldump --defaults-extra-file=\$HOME/.my-portal.cnf --single-transaction --no-tablespaces \
    --routines --triggers '$BD' | gzip > \"\$TMP/bd.sql.gz\"
  tar czf - -C \"\$TMP\" bd.sql.gz -C '$(dirname "$RECIBOS")' '$(basename "$RECIBOS")'" > "$ARCHIVO.parcial"

# Comprobación mínima antes de darlo por bueno.
tar tzf "$ARCHIVO.parcial" | grep -q '^bd.sql.gz$'
mv "$ARCHIVO.parcial" "$ARCHIVO"

ls -1t "$DESTINO"/portal-*.tar.gz | tail -n +31 | xargs -r rm -f
echo "Respaldo: $ARCHIVO ($(du -h "$ARCHIVO" | cut -f1))"
