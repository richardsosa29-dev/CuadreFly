#!/bin/sh
# Paso 2 de rutas.sh: calcula la red de calles y, solo si todo salió bien, reemplaza el mapa en uso.
set -eu
cd /data/nuevo
osrm-extract --verbosity WARNING -p /opt/car.lua -o venezuela.osrm mapa.osm.pbf
osrm-partition --verbosity WARNING venezuela.osrm
osrm-customize --verbosity WARNING venezuela.osrm
rm -f mapa.osm.pbf mapa.md5
touch listo
rm -rf /data/anterior
if [ -d /data/actual ]; then mv /data/actual /data/anterior; fi
mv /data/nuevo /data/actual
rm -rf /data/anterior
du -sh /data/actual
