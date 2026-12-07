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
| API y documentación | http://localhost:8010/docs |

Usuarios de prueba (los crea el seed): `admin@cuadrefly.test` (superadmin), `dueno@laesquina.test` y `dueno@brasaypan.test`. La contraseña es `SEED_PASSWORD` de `.env.example`.

Los puertos del host son 5173 (web), 8010 (API) y 5433 (PostgreSQL).

## Reglas del código

- **Aislamiento por comercio:** toda tabla de un comercio hereda `TenantScoped` y se consulta con `TenantContext` (`api/app/tenancy.py`), que filtra por `tenant_id`. Lo de otro comercio responde 404.
- **Montos:** céntimos enteros. Bs = $ × tasa, redondeado al céntimo (`api/app/money.py`); la web usa la misma regla.
- **Tasa BCV:** se guarda por día en `exchange_rates`; cada pedido y pago guarda la tasa aplicada.
- **Migraciones:** `docker compose run --rm api alembic revision --autogenerate -m "mensaje"`; se aplican solas al arrancar la API.

## Estado

- Semana 1: esquema completo, datos de demo, tienda (inicio, menú, detalle del plato), ingreso al panel y edición de precio y disponibilidad.
- Hito 1: carrito con cupón y delivery gratis desde un monto, entrega por zona o pick-up, pedido programado por franja, envío por WhatsApp con el mensaje armado, seguimiento del pedido y tablero de pedidos en el panel (se actualiza cada 8 s, con sonido).

Cupones de prueba: `BIENVENIDO` (10 % desde $5) y `ESQUINA2` ($2 desde $12) en La Esquina; `DELIVERYGRATIS` (desde $15) en Brasa y Pan.

Siguiente: panel en tiempo real por WebSocket y Pago Móvil conciliado con el simulador de R4.
