# Poner CuadreFly en producción

Todo corre con Docker en un servidor. Cloudflare pone el HTTPS y trae el tráfico del dominio por un túnel, así que el servidor no abre ningún puerto a internet.

```
cliente ─HTTPS─> Cloudflare ─túnel─> tunel (cloudflared) ─> web (nginx: app + /api + /r4) ─> api ─> db, redis
                                                                                        backup ─> ./backups
```

Archivos: `docker-compose.prod.yml`, `.env.prod.example`, `web/Dockerfile`, `web/nginx.conf`, `deploy/backup.sh`.

## 1. Lo que necesitas

- Un servidor Linux (Ubuntu 24.04 sirve) con 2 GB de RAM y 20 GB de disco, con Docker y el plugin compose: `curl -fsSL https://get.docker.com | sh`.
- Un dominio con sus DNS en Cloudflare (plan gratis). En esta guía: `cuadrefly.app`.
- Para los pagos: credenciales de R4 Conecta en modo `sandbox` (pruebas) o `production`. El simulador no arranca en producción.

## 2. Túnel de Cloudflare

1. Cloudflare → Zero Trust → Networks → Tunnels → **Create a tunnel** → Cloudflared. Ponle `cuadrefly`.
2. Copia el **token** (lo que va después de `--token`). Es la llave del túnel: va en `.env.prod` y en ningún otro lado.
3. En **Public hostnames** agrega dos:
   - `cuadrefly.app` → Service `HTTP` · `web:80`
   - `*.cuadrefly.app` → Service `HTTP` · `web:80`
4. Cloudflare crea solo el registro DNS del dominio raíz. Para el comodín, en DNS agrega a mano un `CNAME` con nombre `*` y destino `<id-del-túnel>.cfargotunnel.com`, con la nube naranja (proxied). El id está en la lista de túneles.
5. En SSL/TLS deja el modo **Full** y activa **Always Use HTTPS**.

El panel queda en `https://cuadrefly.app/panel` y cada tienda en `https://<slug>.cuadrefly.app` (también en `https://cuadrefly.app/t/<slug>`).

## 3. Primer arranque

```bash
git clone https://github.com/richardsosa29-dev/CuadreFly.git cuadrefly && cd cuadrefly
cp .env.prod.example .env.prod
nano .env.prod          # completa todo: cada línea dice cómo generar su valor
chmod 600 .env.prod
alias cf='docker compose -f docker-compose.prod.yml --env-file .env.prod'
cf up -d --build
cf ps
```

El alias `cf` se usa en el resto de la guía (`cf logs -f api`, `cf ps`…). Agrégalo a `~/.bashrc` para no repetirlo.

Si la API no arranca, `cf logs api` dice qué falta: fuera de desarrollo se niega a usar el simulador de pagos o las claves de ejemplo.

Guarda una copia de `.env.prod` fuera del servidor (un gestor de contraseñas). Sin `CREDENTIALS_KEY` no se pueden leer las credenciales R4 guardadas.

## 4. Datos iniciales

La base arranca vacía (el seed de demostración no se corre en producción).

```bash
cf exec api python -m app.manage crear-admin tu@correo.com "Tu Nombre"
cf exec api python -m app.manage tasa 36,54
```

- `crear-admin` crea el superadmin y muestra una contraseña temporal **una sola vez**; al entrar a `/panel` pide cambiarla. Desde `/panel/admin` se dan de alta las tiendas con su dueño.
- `tasa` guarda la tasa BCV del día. **Hoy hay que cargarla a mano cada día hábil** (la consulta automática a R4 está pendiente). Sin tasa del día, la tienda usa la última guardada.

## 5. R4 Conecta

Dale a R4 estas direcciones para sus avisos:

- Consulta: `https://cuadrefly.app/r4/R4consulta`
- Notificación: `https://cuadrefly.app/r4/R4notifica`

La API solo acepta avisos desde las IP de R4 (`R4_ALLOWED_IPS`). Detrás del túnel la IP real llega en la cabecera `CF-Connecting-IP` (`TRUSTED_IP_HEADER=cf-connecting-ip`, ya puesto en el compose). Por eso la API no debe quedar expuesta sin pasar por Cloudflare: el compose no le publica puertos.

## 6. Actualizar

```bash
git pull
cf up -d --build
```

Las migraciones de la base corren solas al arrancar la API. Los pedidos no se pierden; el panel se reconecta solo.

## 7. Copias de la base de datos

El servicio `backup` hace una copia al arrancar y otra cada día a las 3:00 (hora de Caracas) en `./backups/cuadrefly-AAAAMMDD-HHMM.dump`, y borra las de más de 14 días (`BACKUP_KEEP_DAYS`).

Esas copias están en el mismo servidor: si el disco muere, se pierden. Llévalas fuera, por ejemplo con `rclone` a Google Drive o a un bucket, en un cron del servidor:

```bash
0 4 * * * rclone copy /ruta/cuadrefly/backups remoto:cuadrefly-backups --max-age 48h
```

Las imágenes subidas (logos, portadas, platos) viven en el volumen `media`. Para copiarlas:

```bash
docker run --rm -v cuadrefly-prod_media:/m -v "$PWD/backups":/b alpine tar czf /b/media-$(date +%F).tgz -C /m .
```

### Restaurar

Primero prueba la copia en una base aparte:

```bash
cf exec backup sh -c 'createdb prueba && pg_restore --no-owner -d prueba /backups/cuadrefly-20261208-0300.dump && psql -d prueba -c "select count(*) from orders"; dropdb prueba'
```

Para reemplazar la base de verdad (se pierde lo que haya después de la copia):

```bash
cf stop api backup
cf exec db dropdb -U cuadrefly cuadrefly
cf exec db createdb -U cuadrefly cuadrefly
cf exec -T db pg_restore -U cuadrefly --no-owner -d cuadrefly < backups/cuadrefly-20261208-0300.dump
cf up -d
```

## 8. Revisar que todo está bien

- `cf ps`: `api` y `web` en `healthy`.
- `curl -s http://127.0.0.1:8080/api/health` desde el servidor.
- `https://cuadrefly.app/panel` abre el ingreso; `https://cuadrefly.app/api/docs` da 404 (la documentación de la API solo existe en desarrollo).
- `cf logs backup` muestra «copia lista» del día.

## Pendiente antes de abrir a clientes

- Tasa BCV automática desde R4 (`/MBbcv`) en lugar de `manage tasa`.
- Credenciales reales de R4 y confirmar los nombres de campo del aviso con la guía R4 Conecta v3.1 (`api/app/r4/adapter.py`).
- Copias fuera del servidor (paso 7) y un aviso si el servidor se cae (por ejemplo, un monitor gratuito contra `https://cuadrefly.app/api/health`).
