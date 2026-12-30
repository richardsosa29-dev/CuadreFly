from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

from .config import settings
from .media import URL_PREFIX, media_root
from .routers import (
    admin,
    auth,
    catalog,
    checkout,
    contact,
    delivery_map,
    dev_sim,
    domains,
    live,
    menu_import,
    panel,
    payouts,
    public,
    pwa,
    r4_settings,
    r4_webhooks,
    rider,
    settlements,
    store_settings,
    team,
)

# La documentación interactiva solo en la laptop: en producción no se publica el mapa de la API.
_docs = settings.is_dev
app = FastAPI(
    title="CuadreFly API",
    version="0.1.0",
    docs_url="/docs" if _docs else None,
    redoc_url="/redoc" if _docs else None,
    openapi_url="/openapi.json" if _docs else None,
)

app.include_router(public.router)
app.include_router(pwa.router)
app.include_router(checkout.router)
app.include_router(catalog.router)
app.include_router(auth.router)
app.include_router(panel.router)
app.include_router(menu_import.router)
app.include_router(admin.router)
app.include_router(live.router)
app.include_router(r4_webhooks.router, prefix="/r4")
app.include_router(r4_webhooks.router, include_in_schema=False)
app.include_router(store_settings.router)
app.include_router(r4_settings.router)
app.include_router(delivery_map.router)
app.include_router(rider.router)
app.include_router(settlements.router)
app.include_router(payouts.router)
app.include_router(domains.router)
app.include_router(team.router)
app.include_router(contact.router)
# Logos y portadas: archivos WebP que la API ya revisó y volvió a codificar (ver media.py).
app.mount(URL_PREFIX, StaticFiles(directory=media_root()), name="media")
# El simulador marca pedidos como pagados sin dinero real: solo existe en la laptop.
# config.py impide arrancar fuera de APP_ENV=development con R4_MODE=simulator.
if settings.is_dev and settings.r4_mode == "simulator":
    app.include_router(dev_sim.router)
    app.include_router(dev_sim.payouts_router)
    app.include_router(dev_sim.delivery_router)


@app.get("/api/health", tags=["sistema"])
async def health() -> dict[str, str]:
    return {"status": "ok"}
