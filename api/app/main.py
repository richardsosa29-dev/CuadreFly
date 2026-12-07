from fastapi import FastAPI

from .routers import auth, checkout, panel, public

app = FastAPI(title="CuadreFly API", version="0.1.0")

app.include_router(public.router)
app.include_router(checkout.router)
app.include_router(auth.router)
app.include_router(panel.router)


@app.get("/api/health", tags=["sistema"])
async def health() -> dict[str, str]:
    return {"status": "ok"}
