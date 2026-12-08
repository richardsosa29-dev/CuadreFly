#!/bin/sh
# Copia diaria de la base de datos (servicio «backup» de docker-compose.prod.yml).
# Deja archivos cuadrefly-AAAAMMDD-HHMM.dump en ./backups y borra los de más de KEEP_DAYS días.
# Restaurar: ver docs/DESPLIEGUE.md
set -eu
KEEP_DAYS="${KEEP_DAYS:-14}"
HOUR="${BACKUP_HOUR:-03}"

dump() {
  file="/backups/cuadrefly-$(date +%Y%m%d-%H%M).dump"
  if pg_dump --format=custom --no-owner --file="$file.tmp"; then
    mv "$file.tmp" "$file"
    echo "$(date '+%F %T') copia lista: $file ($(du -h "$file" | cut -f1))"
  else
    rm -f "$file.tmp"
    echo "$(date '+%F %T') ERROR: la copia falló" >&2
  fi
  find /backups -name 'cuadrefly-*.dump' -mtime +"$KEEP_DAYS" -delete
}

mkdir -p /backups
# Una copia al arrancar, para saber desde el primer día que funciona.
dump
while true; do
  now=$(date +%s)
  next=$(date -d "$(date +%F) $HOUR:00" +%s 2>/dev/null || date -D '%Y-%m-%d %H:%M' -d "$(date +%F) $HOUR:00" +%s)
  [ "$next" -le "$now" ] && next=$((next + 86400))
  sleep $((next - now))
  dump
done
