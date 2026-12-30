# Poner CuadreFly en producción

Todo corre con Docker en un servidor. Cloudflare pone el HTTPS y trae el tráfico del dominio por un túnel, así que el servidor no abre ningún puerto a internet.

```
cliente ─HTTPS─> Cloudflare ─túnel─> tunel (cloudflared) ─> web (nginx: app + /api + /r4) ─> api ─> db, redis
                                                                                        backup ─> ./backups
```

Archivos: `docker-compose.prod.yml`, `.env.prod.example`, `web/Dockerfile`, `web/nginx.conf`, `deploy/backup.sh`, `deploy/rutas.sh`.

## 1. Lo que necesitas

- Un servidor Linux (Ubuntu 24.04) con **4 GB de RAM** y 40 GB de disco, lo más cerca posible de Venezuela. Recomendado: **Vultr en Miami**, plan Cloud Compute de 2 vCPU y 4 GB (unos $20 al mes). Alternativa: DigitalOcean de 4 GB en Nueva York o Atlanta ($24 al mes). Hetzner en EE. UU. subió a unos $37 al mes en 2026, y su sede de Alemania es barata pero queda lejos. Con 2 GB la app corre, pero compilar la web en el mismo servidor puede quedarse sin memoria.
- Docker y su plugin compose: `curl -fsSL https://get.docker.com | sh`.
- Un dominio con sus DNS en Cloudflare (plan gratis). En esta guía: `cuadrefly.app`.
- Para los pagos con Pago Móvil: credenciales de R4 Conecta en modo `sandbox` (pruebas) o `production`. Para una demo sin R4 deja `R4_MODE=sandbox` y las tiendas cobran por WhatsApp. El simulador no arranca en producción.

## 2. Túnel de Cloudflare

1. Cloudflare → Zero Trust → Networks → Tunnels → **Create a tunnel** → Cloudflared. Ponle `cuadrefly`.
2. Copia el **token** (lo que va después de `--token`). Es la llave del túnel: va en `.env.prod` y en ningún otro lado.
3. En **Public hostnames** agrega dos:
   - `cuadrefly.app` → Service `HTTP` · `web:80`
   - `*.cuadrefly.app` → Service `HTTP` · `web:80`
4. Cloudflare crea solo el registro DNS del dominio raíz. Para el comodín, en DNS agrega a mano un `CNAME` con nombre `*` y destino `<id-del-túnel>.cfargotunnel.com`, con la nube naranja (proxied). El id está en la lista de túneles.
5. En SSL/TLS deja el modo **Full** y activa **Always Use HTTPS**.

El panel queda en `https://cuadrefly.app/panel` y cada tienda en `https://<slug>.cuadrefly.app` (también en `https://cuadrefly.app/t/<slug>`). Para que una tienda use su propio dominio, ver el paso 9.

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

La base arranca vacía.

```bash
cf exec api python -m app.manage crear-admin tu@correo.com "Tu Nombre"
cf logs tasa
```

- `crear-admin` crea el superadmin y muestra una contraseña temporal **una sola vez**; al entrar a `/panel` pide cambiarla. Desde `/panel/admin` se dan de alta las tiendas con su dueño, y cada dueño agrega a su personal en **Equipo**.
- **Tasa BCV:** el servicio `tasa` la trae sola cada 30 minutos desde [DolarApi](https://dolarapi.com/docs/venezuela/) (tasa oficial del BCV). `cf logs tasa` debe mostrar «tasa … guardada» o «sin cambios».
  - Si la fuente falla, la tienda sigue con la última tasa guardada y el log dice «AVISO tasa BCV».
  - Si la tasa nueva se aleja más de un 25 % de la anterior, no se guarda y también avisa.
  - Para corregirla a mano: `cf exec api python -m app.manage tasa 36,54`. La tasa manual de ese día manda sobre la automática.

### Demo para presentar (opcional)

Para mostrar CuadreFly antes de conectar R4, carga las dos tiendas de ejemplo con sus fotos:

```bash
cf exec api python -m app.seed
```

- Crea La Esquina y Brasa y Pan con sus menús y fotos, y los usuarios de prueba. La contraseña de esos usuarios es tu `SEED_PASSWORD` de `.env.prod`, no la del ejemplo.
- En producción las dos tiendas cobran **por WhatsApp**: el simulador de Pago Móvil solo existe en la laptop.
- Se abren en `https://laesquina.<tu dominio>` y `https://brasaypan.<tu dominio>`, y la página de venta en `https://<tu dominio>`.
- Volver a correrlo deja esas dos tiendas como nuevas. Cuando ya no las necesites, suspéndelas desde `/panel/admin`.

## 5. R4 Conecta

Cada tienda conecta su propia cuenta en **Mi tienda → «Pago Móvil con R4 Conecta»**. Lo hace el dueño, con su contraseña:

1. Pega el token **Commerce** que le dio R4, el teléfono del Pago Móvil del comercio y el RIF.
2. Le da a R4 las tres direcciones (`/R4consulta`, `/R4notifica` y `/SIMF`) y su token de avisos, que está en la misma pantalla.
3. Registra la IP del servidor en su cuenta R4. Para que la pantalla la muestre, pon `SERVER_PUBLIC_IP` en `.env.prod`.
4. «Probar conexión» le pregunta la tasa BCV a R4: comprueba el token, la firma y la IP sin mover dinero.
5. Hace un Pago Móvil pequeño a su propio comercio. Cuando llega el aviso, ya puede encender el cobro en línea.

El token de avisos dice de qué tienda es cada uno. Crear otro apaga el cobro en línea hasta que R4 empiece a usar el nuevo.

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

## 9. Dominio propio de cada tienda (Cloudflare for SaaS)

Una tienda puede abrir también en un dominio suyo, por ejemplo `pedidos.mirestaurante.com`, además de `<slug>.cuadrefly.app`. El HTTPS de esos dominios lo pone **Cloudflare for SaaS** (Custom Hostnames) en la zona `cuadrefly.app`, y el tráfico entra por el mismo túnel.

```
cliente ─HTTPS─> pedidos.mirestaurante.com ─CNAME─> tiendas.cuadrefly.app (Cloudflare for SaaS)
        ─> regla de origen (Host = tiendas.cuadrefly.app) ─> túnel ─> web ─> /api/public/domains/resolve
```

La web pregunta a la API de qué tienda es el host (`GET /api/public/domains/resolve?host=…`). Solo responden los dominios **aprobados** en el superadmin, y lo hace con el nombre que el navegador ve, así que el Host que llega al servidor da igual.

### Una sola vez

1. **Destino del CNAME.** En el túnel (Zero Trust → Networks → Tunnels → `cuadrefly` → Public hostnames) agrega `tiendas.cuadrefly.app` → `HTTP` · `web:80`. Cloudflare crea su registro DNS. «tiendas» está reservado: ninguna tienda puede usar ese slug. Si eliges otro nombre, ponlo en `CUSTOM_DOMAIN_TARGET` en `.env.prod`.
2. **Activar Custom Hostnames.** En la zona `cuadrefly.app` → SSL/TLS → **Custom Hostnames** → Enable. Cloudflare puede pedir un método de pago aunque los primeros 100 dominios sean gratis; revisa el precio vigente en ese momento.
3. **Fallback origin:** en la misma pantalla pon `tiendas.cuadrefly.app` y espera a que diga **Active**.
4. **Que el túnel acepte esos dominios.** Las reglas del túnel se eligen por el Host, y `pedidos.mirestaurante.com` no está en ninguna, así que sin este paso el túnel responde 404. Hay dos formas:
   - **Regla de origen (recomendada).** Zona `cuadrefly.app` → Rules → **Origin Rules** → Create rule. Cuando: *Custom filter expression*
     `(not http.host contains "cuadrefly.app")` → Host Header: **Rewrite to** `tiendas.cuadrefly.app`. Así el túnel lo ve como `tiendas.cuadrefly.app` y lo manda a `web:80`.
   - **Túnel con archivo de configuración** (si alguna vez se pasa a un túnel gestionado localmente): la última regla del `config.yml` sin `hostname`, `service: http://web:80`, en vez de `http_status:404`.

   Confirma en el panel de Cloudflare que la regla de origen está disponible en tu plan; si no, usa la segunda forma.

### Por cada tienda que pide su dominio

1. El dueño lo escribe en **Panel → Mi tienda → Dominio propio**. Ahí ve el registro que tiene que crear en su proveedor:
   `CNAME` · `pedidos` → `tiendas.cuadrefly.app`. Si su DNS también está en Cloudflare, el registro puede ir en gris (solo DNS) o en naranja.
2. En **/panel/admin** aparece en «Dominios propios» como *Esperando aprobación*. «Comprobar DNS» revisa que el dominio llegue a las mismas IP que `tiendas.cuadrefly.app` (si el dueño lo tiene en naranja en su propia cuenta de Cloudflare, puede decir que no apunta aunque funcione: fíjate en el paso 3).
3. En Cloudflare → Custom Hostnames → **Add Custom Hostname**: el dominio exacto (`pedidos.mirestaurante.com`), validación del certificado **HTTP**, TLS mínimo 1.2. Con el CNAME ya creado, en unos minutos *Hostname status* y *Certificate status* quedan en **Active**. Si el CNAME aún no existe, Cloudflare muestra un registro TXT que el dueño puede crear para validar antes.
4. Abre `https://pedidos.mirestaurante.com` (debe salir «Esta tienda todavía no está lista», servida por CuadreFly y con candado) y luego **Aprobar** en el superadmin. Desde ese momento abre la tienda. La respuesta de la API se guarda 5 minutos en el navegador.

Para quitar un dominio: «Desactivar» en el superadmin (o el dueño lo quita en su panel) y bórralo de Custom Hostnames en Cloudflare.

Las llamadas a la API de Cloudflare para dar de alta los Custom Hostnames **no están automatizadas**: hoy es un paso a mano. Si se automatiza, hará falta un token con permiso *SSL and Certificates: Edit* sobre la zona; decídelo antes de hacerlo.

### Lo que hay que saber

- Cada dominio es un sitio aparte para el navegador: la tienda instalada en el teléfono, el carrito y la sesión del panel de `pedidos.mirestaurante.com` no son los mismos que los de `laesquina.cuadrefly.app`. El manifest usa `start_url` y `scope` `/`, y el service worker (`/sw.js`) se registra en el propio dominio; la tienda instalada abre sin señal porque recuerda de qué tienda es el dominio.
- Un dominio sin aprobar que apunte al túnel muestra «Esta tienda todavía no está lista», nunca otra tienda.
- Si la tienda se suspende, su dominio deja de resolver junto con su subdominio.

### Probarlo en la laptop

En desarrollo se aceptan dominios `*.localhost` de tres partes o más (el navegador los manda a 127.0.0.1 sin tocar el archivo hosts):

1. Entra al panel como dueño de La Esquina → Mi tienda → Dominio propio → `pedidos.laesquina.localhost`.
2. Entra como superadmin → /panel/admin → Dominios propios → Aprobar.
3. Abre `http://pedidos.laesquina.localhost:5173/`.

Con el archivo hosts también sirve cualquier dominio de prueba (`127.0.0.1 tienda.test`): escríbelo en el panel, apruébalo y abre `http://tienda.test:5173/`.

## 10. Continuar con Google (opcional)

Permite entrar al panel con la cuenta de Google en vez de contraseña. Solo entra quien ya tiene acceso: Google no crea usuarios nuevos (los agrega el dueño en **Equipo** o el superadmin).

1. En [Google Cloud Console](https://console.cloud.google.com/) crea un proyecto (por ejemplo «CuadreFly»).
2. **APIs y servicios → Pantalla de consentimiento de OAuth:** tipo «Externo», nombre «CuadreFly», tu correo de soporte. Publícala.
3. **Credenciales → Crear credenciales → ID de cliente de OAuth → Aplicación web.** En «Orígenes de JavaScript autorizados» agrega `https://cuadrefly.app` (tu dominio raíz; el panel vive ahí). Para probar en la laptop agrega también `http://localhost:5173`.
4. Copia el **ID de cliente** (termina en `.apps.googleusercontent.com`) en `.env.prod` como `GOOGLE_CLIENT_ID=…` y reinicia: `cf up -d`.
5. En `/panel` aparece «Continuar con Google» debajo de «Entrar».

El ID de cliente no es secreto (va en la página), pero sin él la API no acepta ingresos con Google. La API verifica cada token con las llaves públicas de Google: firma, que sea para tu app, que no haya vencido y que el correo esté verificado.

## 11. Correo y código para entrar

Después de la contraseña, el panel pide un código de 6 números que llega por correo. Es obligatorio para el superadmin; cada dueño o gerente lo activa en **Equipo**. Quien entra con Google no lo necesita: Google ya comprobó su cuenta.

1. Contrata un servicio de envío con SMTP. Con pocos correos al día suele alcanzar un plan gratis; confirma el límite al registrarte.
2. En ese servicio agrega tu dominio y copia en Cloudflare los registros DNS que te pida (SPF, DKIM y, si lo ofrece, DMARC). Sin ellos los correos caen en no deseado.
3. Completa `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` y `MAIL_FROM` en `.env.prod`, y reinicia con `cf up -d`.
4. Entra a `/panel` con tu superadmin y confirma que llega el código. El correo que uses en `crear-admin` tiene que ser real.

- El código vence en 10 minutos y sirve una sola vez. Con 5 equivocados, esa cuenta espera 15 minutos.
- Si el servicio de correo se cae, quien usa código no puede entrar hasta que vuelva. En una emergencia: `LOGIN_CODE=off` en `.env.prod`, `cf up -d`, y vuelve a ponerlo en `on` después.
- Para una demo sin correo, deja `LOGIN_CODE=off`. No lo dejes así con clientes reales.

## 12. Delivery por GPS: rutas y mapa

El motor funciona sin configurar nada, pero sin proveedor de rutas **estima** la distancia (línea recta × 1,35).
Para cobrar por calles reales, usa el servidor de rutas propio (OSRM), que ya viene preparado y no cobra por consulta.

### Encenderlo

1. En `.env.prod` deja estas dos líneas (quita el `#`):

   ```
   COMPOSE_PROFILES=rutas
   ROUTING_API_URL=http://osrm:5000
   ```

2. Una sola vez, crea un archivo de intercambio de 4 GB. Sin él, un servidor de 4 GB no alcanza para preparar el mapa:

   ```bash
   sudo fallocate -l 4G /swapfile && sudo chmod 600 /swapfile
   sudo mkswap /swapfile && sudo swapon /swapfile
   echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
   ```

3. Descarga y prepara el mapa de Venezuela, y reinicia la API para que lo use:

   ```bash
   sh deploy/rutas.sh
   cf up -d
   ```

Descarga 129 MB y ocupa unos 900 MB de disco (el doble mientras se actualiza). Preparar tarda unos minutos y usa hasta
2,8 GB entre memoria e intercambio; después el servidor ocupa unos 600 MB. Hazlo a una hora tranquila. No abre puertos: solo lo consulta la API.

Para comprobarlo, el panel (Entrega → «Delivery por GPS») debe decir «por calles» al tocar el mapa, no «distancia estimada».

### Actualizar las calles

Repite `sh deploy/rutas.sh` cada uno o dos meses. El mapa anterior sigue atendiendo hasta que el nuevo está listo; el cambio
tarda unos segundos, y en ese momento la tienda estima la distancia. Si la descarga o la preparación falla, no cambia nada.

OSRM calcula para carro y sin tráfico: en hora pico la moto puede tardar más. Compénsalo con el costo por minuto.

### Alternativa: Mapbox

Con `MAPBOX_TOKEN` no hace falta el servidor propio; revisa su precio por consulta. Si están los dos, gana Mapbox.

### Lo que hay que saber

No uses `router.project-osrm.org` en producción: es un servidor de demostración y puede cortarte. Si el proveedor falla,
la tienda sigue vendiendo con la distancia estimada y vuelve a intentar al minuto.

El fondo del mapa sale de OpenFreeMap, gratis y sin clave, pero sin garantía de servicio. `VITE_MAP_TILES_URL` lo cambia
por otro con el mismo esquema (OpenMapTiles); hay que volver a compilar la web. Si no carga, la ruta y los pines se ven igual.

La ubicación del teléfono solo funciona con **https**. El proveedor de rutas recibe dos puntos del mapa, nunca nombres
ni teléfonos. La posición de la moto se borra al entregar o cancelar.

## 13. Abonos a motorizados por R4

Salen por **Crédito Inmediato** desde la cuenta R4 de cada tienda, según la Guía de Integración R4 Conecta v3.1:

| Destino | Servicio | Qué se firma (HMAC-SHA256 con el token Commerce) |
|---|---|---|
| Teléfono y banco | `/CreditoInmediato` | Banco + Cédula + Teléfono + Monto |
| Cuenta de 20 dígitos | `/CICuentas` | Cédula + Cuenta + Monto |
| Consulta de una operación | `/ConsultarOperaciones` | el `uuid` |

**Mueven dinero real y salen apagados.** Para encenderlos:
1. La tienda conecta su cuenta R4 (sección 5) y «Probar conexión» sale bien.
2. La IP fija del servidor está registrada en la cuenta R4 de esa tienda (R4 permite 3 como máximo).
3. Pon `R4_MODE=production` y `R4_PAYOUTS_ENABLED=true`, y revisa los topes (`R4_PAYOUT_MAX_USD`, `R4_PAYOUTS_MAX_USD_PER_DAY`).
4. Haz un abono de $1 a un teléfono tuyo y otro a una cuenta tuya. **La guía no menciona un ambiente de pruebas:** el primero ya es real.

Pregúntale a R4, porque la guía no lo aclara:
- La cabecera `Commerce`: ¿es el mismo token con el que se firma? Así está en el código.
- `/ConsultarOperaciones`: el texto dice `Id` y el ejemplo manda `uuid`. Usamos `uuid`.
- El aviso `/SIMF` de un rechazo no trae el `id`. Al recibir uno, preguntamos por todos los que están en espera.
- ¿Hay un ambiente de pruebas, o un aviso cuando el banco devuelve un abono ya hecho?

La petición no lleva un número nuestro: **si se envía dos veces, R4 paga dos veces**. Por eso la app nunca reenvía. Si R4 no
contesta, el abono queda «Procesando» y a los 15 minutos el dueño lo busca en su banco por el concepto (`MOTO XXXXXXXX`) y lo cierra a mano.

## Pendiente antes de abrir a clientes

- Cuando R4 dé acceso, cambiar la fuente de la tasa de DolarApi a su `/MBbcv` (solo `api/app/bcv.py`).
- Credenciales reales de R4 (token Commerce de cada tienda) y una prueba con montos pequeños. Los campos ya siguen la guía R4 Conecta v3.1.
- Copias fuera del servidor (paso 7) y un aviso si el servidor se cae (por ejemplo, un monitor gratuito contra `https://cuadrefly.app/api/health`).
