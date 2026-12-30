#!/bin/sh
# Descarga el mapa de Venezuela (OpenStreetMap, por Geofabrik) y lo prepara para calcular rutas.
# Se corre en el servidor, desde la carpeta del proyecto:  sh deploy/rutas.sh
# Repítelo cada uno o dos meses para traer calles nuevas. Si algo falla, sigue funcionando el mapa anterior.
set -eu
cd "$(dirname "$0")/.."
cf() { docker compose -f docker-compose.prod.yml --env-file "${ENV_FILE:-.env.prod}" "$@"; }

# Preparar el mapa pide unos 2,8 GB. Sin espacio, Linux lo cierra a la mitad: mejor avisar antes.
if [ -r /proc/meminfo ]; then
  libre=$(awk '/^(MemAvailable|SwapFree):/ {n += $2} END {print int(n / 1024)}' /proc/meminfo)
  if [ "$libre" -lt 3200 ]; then
    echo "Hay ${libre} MB libres entre memoria e intercambio, y hacen falta 3200." >&2
    echo "Crea un archivo de intercambio (docs/DESPLIEGUE.md, sección 12) y vuelve a intentar." >&2
    exit 1
  fi
fi

falla() {
  echo "No se pudo $1. El mapa anterior, si había, sigue en uso." >&2
  exit 1
}

echo "1/3 Descargando el mapa…"
cf run --rm --no-deps rutas-descarga || falla "descargar el mapa"
echo "2/3 Preparando las rutas (unos minutos)…"
cf run --rm --no-deps rutas-prepara || falla "preparar el mapa"
echo "3/3 Poniendo el mapa nuevo en uso…"
cf --profile rutas up -d --no-deps --force-recreate osrm
echo "Listo. En .env.prod deben estar COMPOSE_PROFILES=rutas y ROUTING_API_URL=http://osrm:5000"
