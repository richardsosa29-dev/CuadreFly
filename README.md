# CuadreFly

Tienda en línea para restaurantes venezolanos, con pedidos por delivery o pick-up y cobro conciliado con R4 Conecta. Una sola plataforma para todos los comercios (multi-tenant).

La especificación, el alcance de la demo y los mockups están en la carpeta de documentos del proyecto (OneDrive › Desktop › CuadreFly).

## Estructura

```
api/   FastAPI + SQLAlchemy 2 (async, psycopg 3) + Alembic
web/   React + Vite + TypeScript (tienda del cliente y panel)
docker-compose.yml   PostgreSQL, Redis, API y web
```

## Levantar la demo

```powershell
docker compose up -d
docker compose exec api python -m app.seed
```

| Qué | Dónde |
| --- | --- |
| Índice local | http://localhost:5173 |
| Tienda La Esquina | http://laesquina.localhost:5173 (o http://localhost:5173/t/laesquina) |
| Tienda Brasa y Pan | http://brasaypan.localhost:5173 |
| Panel | http://localhost:5173/panel |
| Banco simulado (R4) | http://localhost:5173/banco |
| API y documentación | http://localhost:8010/docs |

Usuarios de prueba (los crea el seed): `admin@cuadrefly.test` (superadmin), `dueno@laesquina.test` y `dueno@brasaypan.test` (dueños), `caja@laesquina.test` (caja) y `cocina@laesquina.test` (cocina). La contraseña es `SEED_PASSWORD` de `.env.example`.

Los puertos del host son 5173 (web), 8010 (API) y 5433 (PostgreSQL).

### Abrirla en el teléfono (túnel de Cloudflare)

Un túnel temporal da una dirección `https://….trycloudflare.com` que llega a tu computadora, sin cuenta ni configuración. Con HTTPS la tienda se puede instalar y abrir sin señal.

```powershell
docker compose --profile tunel up -d tunel
docker compose logs tunel | Select-String trycloudflare
```

Abre en el teléfono la dirección que aparece, más `/t/laesquina` para la tienda o `/panel` para el panel. Cada vez que arranca el túnel la dirección cambia. Para cerrarlo: `docker compose stop tunel`. Si la dirección deja de abrir (los túneles temporales se caen tras un rato), pide una nueva con `docker compose --profile tunel up -d --force-recreate tunel` y vuelve a leer los logs.

Mientras está abierto, cualquiera con la dirección ve la demo y las contraseñas de prueba están en el repositorio: ciérralo al terminar. Si Cloudflare responde «429» (demasiadas peticiones), el servicio reintenta solo en unos segundos. Las tiendas por subdominio (`laesquina.localhost`) no pasan por el túnel; usa `/t/<tienda>`.

## Producción

Imágenes compiladas (nginx sirve la app y pasa `/api` y `/r4` a la API), túnel de Cloudflare con nombre, IP real del cliente, copias diarias de la base y comandos `python -m app.manage crear-admin | tasa`. Paso a paso: [docs/DESPLIEGUE.md](docs/DESPLIEGUE.md).

## Reglas del código

- **Aislamiento por comercio:** toda tabla de un comercio hereda `TenantScoped` y se consulta con `TenantContext` (`api/app/tenancy.py`), que filtra por `tenant_id`. Lo de otro comercio responde 404.
- **Montos:** céntimos enteros. Bs = $ × tasa, redondeado al céntimo (`api/app/money.py`); la web usa la misma regla.
- **Tasa BCV:** se guarda por día en `exchange_rates`; cada pedido y pago guarda la tasa aplicada.
- **Roles en el panel** (`TenantContext.require_role` en la API, `web/src/panel/roles.ts` en la web): dueño y gerente lo pueden todo; caja no cambia precios, no importa el menú ni ve la Caja del día; cocina solo ve pedidos y menú, mueve pedidos a «preparando» y «listo» y marca platos agotados.
- **Referencia de pago:** para asociar un Pago Móvil sin pedido, el cliente da la referencia completa (mínimo 6 dígitos, sin contar ceros a la izquierda) y el teléfono desde el que pagó; el monto debe ser el exacto del pedido. Máximo 5 intentos por pedido y 30 por IP cada hora; si no calza, el mensaje no dice qué dato falló.
- **Antes de publicar:** con `APP_ENV=staging` o `production` la API se niega a arrancar si `R4_MODE=simulator` o si `JWT_SECRET` (mínimo 32 caracteres), `CREDENTIALS_KEY` o `SEED_PASSWORD` son los de ejemplo (`api/app/config.py`). El simulador de pagos solo existe con `APP_ENV=development`.
- **Avisos de R4:** sin un código de comercio válido no se guarda nada (401), y se rechazan avisos de más de 8 KB.
- **Ingreso:** 5 intentos fallidos por correo y 30 por IP cada 15 minutos (`api/app/ratelimit.py`); la respuesta tarda lo mismo exista o no el correo.
- **Panel en vivo:** el WebSocket usa un pase de un solo uso que vence en 30 s (`POST /api/panel/:slug/live-ticket`), nunca la sesión en la URL. Cocina no recibe avisos de pagos. Una tienda suspendida no puede usar su panel (403); el superadmin sí entra.
- **Seguimiento público:** muestra la cédula y la referencia ocultas (`V-•••••678`, `••••1234`), solo el primer nombre y nunca la dirección; el enlace de WhatsApp con los datos solo se entrega los primeros 30 minutos.
- **Letra y contraste:** los tamaños de letra van en `rem` (siguen el ajuste del teléfono, también Dynamic Type en iPhone). El texto sobre el color de la tienda se elige con `onColor` y los textos del color de marca usan `--brand-ink` (`web/src/lib/format.ts`), siempre con contraste de al menos 4,5:1.
- **Migraciones:** `docker compose run --rm api alembic revision --autogenerate -m "mensaje"`; se aplican solas al arrancar la API.

## Estado

- Semana 1: esquema completo, datos de demo, tienda (inicio, menú, detalle del plato), ingreso al panel y edición de precio y disponibilidad.
- Hito 1: carrito con cupón y delivery gratis desde un monto, entrega por zona o pick-up, pedido programado por franja, envío por WhatsApp con el mensaje armado, seguimiento del pedido y tablero de pedidos en el panel con sonido.

Cupones de prueba: `BIENVENIDO` (10 % desde $5) y `ESQUINA2` ($2 desde $12) en La Esquina; `DELIVERYGRATIS` (desde $15) en Brasa y Pan.

- Pago Móvil conciliado: en La Esquina, «Pagar en línea» muestra el monto exacto en Bs con la tasa congelada 15 min. El aviso de R4 (`/r4/R4consulta`, `/r4/R4notifica`) se guarda una sola vez por referencia y concilia el pedido por cédula y monto exacto; si no calza, queda «sin pedido» y el cliente lo asocia pegando la referencia. El panel recibe todo en vivo por WebSocket (Redis pub/sub) y tiene la pestaña Pagos.
- Simulador de R4 (`R4_MODE=simulator`): botón «Demo: simular el Pago Móvil» en la pantalla de pago y la página `/banco` para mandar un pago con otra cédula u otro monto. Los nombres de campo del aviso son provisionales hasta tener la guía R4 Conecta v3.1; solo cambian `api/app/r4/adapter.py` y el simulador.

- Caja en el panel (`/panel/:slug/caja`, `GET /api/panel/:slug/summary?day=`): ventas del día en $ y en Bs (cada pedido a su tasa), ticket promedio, cobros por método con lo conciliado por R4, pedidos que esperan pago y pagos sin pedido, ventas por hora y lo más pedido. Se puede ver cualquier día anterior y se actualiza en vivo. No cuenta los cancelados ni los que esperan su Pago Móvil.

- Superadmin (`/panel/admin`, `api/app/routers/admin.py`): lista de tiendas con filtros por estado, alta de tienda con su dueño (la contraseña temporal se muestra una sola vez y el dueño debe cambiarla al entrar) y cambio de estado prueba/activa/suspendida. Un correo que ya tiene cuenta solo se vincula si se confirma.
- Importar el menú desde CSV (pestaña Menú → «Importar desde Excel», `api/app/routers/menu_import.py`): plantilla descargable, lee archivos de Excel en español (Windows-1252 y «;») y de Google Sheets, vista previa fila por fila y aplicar todo o nada. Lo aplicado es exactamente lo previsualizado: si el menú cambió entre medio, pide revisar de nuevo.

- Revisión de seguridad y accesibilidad: arreglados los 16 puntos. Además de lo anterior: la ficha del plato retiene el foco del teclado y lo devuelve al cerrar; bordes de campos visibles; aviso visible de pedido nuevo (cartel, número en el título de la pestaña y vibración), no solo sonido; controles táctiles de 44 px; selectores de entrega anunciados como botones; grises más oscuros; tablas y gráfico desplazables con teclado; y sin animaciones para quien pide menos movimiento.
- Diseño con los principios de Emil Kowalski: todo lo que se toca responde encogiéndose un poco; curvas de movimiento propias (`--ease-out`, `--ease-drawer`); la ficha del plato sube desde abajo con la curva de iOS y sale más rápido de lo que entra; el selector Delivery/Pick-up desliza su pastilla; la barra del carrito entra con `@starting-style`; solo se animan `transform` y `opacity`; los efectos de pasar el ratón no se activan en el teléfono; y con «reducir movimiento» se quitan los desplazamientos pero quedan los fundidos.
- Mi tienda (`/panel/:slug/mi-tienda`, `api/app/routers/store_settings.py`): logo, portada, nombre, eslogan y color con vista previa en vivo. El texto sobre el color se elige solo para que se lea. Las imágenes se revisan y se vuelven a codificar como WebP (`api/app/media.py`): logo 512 × 512, portada 1600 × 640, máximo 5 MB; en la laptop quedan en `api/media/`.
- Entrega y horarios (`/panel/:slug/entrega`): pausar pedidos, tiempo de preparación, zonas con tarifa y tiempo, delivery gratis desde, pedido mínimo, pick-up y dirección, pedidos programados, horario por día (hasta 3 turnos) y WhatsApp. Una zona con pedidos no se borra: queda pausada. Solo dueño, gerente o superadmin.
- Tienda instalable (PWA): cada tienda tiene su manifest y sus íconos (`api/app/routers/pwa.py`: `/api/public/stores/:slug/manifest.webmanifest` e `icon-192|512.png`, dibujados con su logo o su inicial sobre su color). El service worker (`web/public/sw.js`) abre la tienda y el menú sin señal: red primero con espera de 4 s y luego lo guardado; nunca guarda el panel, la sesión ni los pedidos. Con señal descarga en segundo plano el detalle de cada plato (salvo con ahorro de datos). El carrito ya vivía en el teléfono; sin conexión se avisa arriba y no se deja enviar el pedido. Tarjeta «Instalar» en Android y explicación de «Agregar a inicio» en iPhone. Requiere HTTPS o localhost.
- Rediseño visual: el panel tiene barra lateral oscura con el degradado de CuadreFly (naranja → fucsia → violeta), página de **Inicio** con portada, cifras del día, pasos para dejar la tienda a punto y un teléfono que muestra la tienda real; ingreso a pantalla partida. Estilos en `web/src/panel/panel.css`, bajo `body.theme-panel`. La tienda estrena portada con malla del color de la marca, datos de entrega en la portada, tarjetas que flotan, botón «+» en cada plato y barra de carrito con brillo (`web/src/store/store-theme.css`). **Pedido manual**: desde Pedidos, el dueño, el gerente o la caja cargan un pedido que llegó por teléfono o al mostrador (`POST /api/panel/{slug}/orders`); entra directo a «Nuevos» con la etiqueta «Caja», usa los mismos precios, opciones y zonas de la tienda, y no le aplican el horario ni el pedido mínimo. Queda registrado en la auditoría. Pedidos tiene columnas por color de estado, tarjetas con su franja de color y aviso de atraso, y un indicador «En vivo»; Caja y Pagos usan cifras grandes con una tarjeta oscura destacada. En la tienda, la ficha del plato resalta lo elegido, «Entrega y pago» numera sus pasos, el monto del Pago Móvil va en una tarjeta destacada y el seguimiento muestra el estado con una barra de avance.
- Editor de menú completo (`/panel/:slug/menu`, `api/app/routers/catalog.py`, solo dueño, gerente o superadmin): categorías (crear, renombrar, ocultar, ordenar, borrar si están vacías), platos (foto WebP de 800 × 800, descripción, precio, costo y margen, etiquetas, disponibilidad, mover de categoría, ordenar, borrar) y grupos de opciones con mínimo, máximo y precio extra. Al editar se conservan los ids de las opciones, así los carritos abiertos siguen sirviendo. Cada cambio queda en la auditoría. Caja y cocina siguen marcando agotados desde `panel.py`.

Cómo probar todo a mano: [docs/PRUEBAS.md](docs/PRUEBAS.md).
