#!/bin/sh
# Paso 1 de rutas.sh: descarga el mapa y comprueba que llegó completo.
set -eu
rm -rf /data/nuevo
mkdir -p /data/nuevo
cd /data/nuevo
wget -q -T 60 -O mapa.osm.pbf "$MAPA_URL"
wget -q -T 60 -O mapa.md5 "$MAPA_URL.md5"
if [ "$(cut -d' ' -f1 mapa.md5)" != "$(md5sum mapa.osm.pbf | cut -d' ' -f1)" ]; then
  echo "La descarga llegó dañada. Vuelve a intentar." >&2
  exit 1
fi
