from fastapi import FastAPI

from .config import settings
from .routers import admin, auth, checkout, dev_sim, live, menu_import, panel, public, r4_webhooks

app = FastAPI(title="CuadreFly API", version="0.1.0")

app.include_router(public.router)
app.include_router(checkout.router)
app.include_router(auth.router)
app.include_router(panel.router)
app.include_router(menu_import.router)
app.include_router(admin.router)
app.include_router(live.router)
app.include_router(r4_webhooks.router)
if settings.r4_mode == "simulator":
    app.include_router(dev_sim.router)


@app.get("/api/health", tags=["sistema"])
async def health() -> dict[str, str]:
    return {"status": "ok"}
