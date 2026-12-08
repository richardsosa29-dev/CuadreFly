from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

from .config import settings
from .media import URL_PREFIX, media_root
from .routers import (
    admin,
    auth,
    catalog,
    checkout,
    dev_sim,
    live,
    menu_import,
    panel,
    public,
    pwa,
    r4_webhooks,
    store_settings,
)

app = FastAPI(title="CuadreFly API", version="0.1.0")

app.include_router(public.router)
app.include_router(pwa.router)
app.include_router(checkout.router)
app.include_router(catalog.router)
app.include_router(auth.router)
app.include_router(panel.router)
app.include_router(menu_import.router)
app.include_router(admin.router)
app.include_router(live.router)
app.include_router(r4_webhooks.router)
app.include_router(store_settings.router)
# Logos y portadas: archivos WebP que la API ya revisó y volvió a codificar (ver media.py).
app.mount(URL_PREFIX, StaticFiles(directory=media_root()), name="media")
# El simulador marca pedidos como pagados sin dinero real: solo existe en la laptop.
# config.py impide arrancar fuera de APP_ENV=development con R4_MODE=simulator.
if settings.is_dev and settings.r4_mode == "simulator":
    app.include_router(dev_sim.router)


@app.get("/api/health", tags=["sistema"])
async def health() -> dict[str, str]:
    return {"status": "ok"}
