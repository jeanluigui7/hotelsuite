#!/usr/bin/env bash
# Respaldo diario de la biblioteca multimedia de la web (fotos, videos y audios) — WEB FASE 03.
#
# Copia el volumen Docker de la biblioteca a carpetas fechadas. Cada copia es completa, pero los archivos
# que no cambiaron se comparten con la copia anterior (enlaces duros de rsync --link-dest): 7 copias
# ocupan casi lo mismo que una. Se conservan las últimas KEEP copias.
#
# Uso (cron diario en el VPS):   30 3 * * * /root/hotelsuite/scripts/backup-media.sh >> /var/log/hotelsuite-media-backup.log 2>&1
# Restaurar (con el backend detenido):
#   rsync -a --delete /root/hotelsuite/backups/media/media_AAAA-MM-DD_HHMMSS/ "$(docker volume inspect hotelsuite_web_media_prod --format '{{ .Mountpoint }}')"/
set -euo pipefail

VOLUME="${MEDIA_VOLUME:-hotelsuite_web_media_prod}"
DEST="${MEDIA_BACKUP_DIR:-/root/hotelsuite/backups/media}"
KEEP="${MEDIA_BACKUP_KEEP:-7}"

command -v rsync >/dev/null 2>&1 || { echo "[$(date)] ERROR: rsync no está instalado (apt-get install -y rsync)"; exit 1; }

SRC="$(docker volume inspect "$VOLUME" --format '{{ .Mountpoint }}' 2>/dev/null || true)"
if [ -z "$SRC" ] || [ ! -d "$SRC" ]; then
  echo "[$(date)] ERROR: no se encontró el volumen $VOLUME"
  exit 1
fi

mkdir -p "$DEST"
# Copias a medio hacer de una ejecución interrumpida.
find "$DEST" -mindepth 1 -maxdepth 1 -type d -name 'media_*.partial' -exec rm -rf -- {} +
STAMP="$(date +%Y-%m-%d_%H%M%S)"
TARGET="$DEST/media_$STAMP"
LAST="$(find "$DEST" -mindepth 1 -maxdepth 1 -type d -name 'media_*' | sort | tail -n 1)"

if [ -n "$LAST" ]; then
  rsync -a --delete --link-dest="$LAST" "$SRC"/ "$TARGET.partial"/
else
  rsync -a --delete "$SRC"/ "$TARGET.partial"/
fi
mv "$TARGET.partial" "$TARGET"

# Retención por nombre (la fecha va en el nombre; rsync conserva la fecha original de los archivos).
find "$DEST" -mindepth 1 -maxdepth 1 -type d -name 'media_*' ! -name '*.partial' | sort | head -n -"$KEEP" | while read -r old; do
  case "$old" in
    "$DEST"/media_*) rm -rf -- "$old" ;;
  esac
done

FILES="$(find "$TARGET" -type f | wc -l)"
echo "[$(date)] Respaldo de medios OK: media_$STAMP | $FILES archivos | $(du -sh "$TARGET" | cut -f1) | total respaldos: $(du -sh "$DEST" | cut -f1) | disco: $(df -h / | awk 'NR==2{print $5" usado, "$4" libre"}')"
