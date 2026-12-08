"""Tienda instalable: el manifest y los íconos de cada tienda.

Cada comercio se instala en la pantalla de inicio con su propio nombre, color e ícono. El ícono se
dibuja con el logo que subió el dueño; si no hay logo, con la inicial sobre el color de la marca.
"""

import asyncio
import hashlib
import json
from functools import lru_cache
from io import BytesIO
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Response, status
from PIL import Image, ImageDraw, ImageFont

from ..media import URL_PREFIX, media_root
from ..models import Tenant
from ..tenancy import PublicTenant

router = APIRouter(prefix="/api/public/stores/{slug}", tags=["tienda"])

BACKGROUND = "#E9DCC9"  # el fondo de la tienda: lo que se ve mientras abre
DARK_INK = "#1F1410"
SIZES = (192, 512)
Purpose = Literal["any", "maskable"]


def _version(t: Tenant) -> str:
    """Cambia cuando cambia algo que se ve en el ícono, para que el teléfono no se quede con uno viejo."""
    raw = f"{t.name}|{t.brand_color}|{t.logo_url or ''}"
    return hashlib.sha256(raw.encode()).hexdigest()[:10]


@router.get("/manifest.webmanifest")
async def manifest(ctx: PublicTenant, base: str = Query("", max_length=80)) -> Response:
    t = ctx.tenant
    # La tienda vive en su subdominio (base vacía) o, por el túnel temporal, bajo /t/<slug>.
    if base not in ("", f"/t/{t.slug}"):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Ruta de la tienda inválida.")
    v = _version(t)
    body = {
        "id": f"{base}/",
        "name": t.name,
        "short_name": t.name if len(t.name) <= 12 else t.name.split(" ")[0][:12],
        "description": t.tagline or f"Pide en {t.name} desde tu teléfono.",
        "lang": "es-VE",
        "start_url": f"{base}/",
        "scope": f"{base}/",
        "display": "standalone",
        "orientation": "portrait",
        "background_color": BACKGROUND,
        "theme_color": BACKGROUND,
        "icons": [
            {
                "src": f"/api/public/stores/{t.slug}/icon-{size}.png?purpose={purpose}&v={v}",
                "sizes": f"{size}x{size}",
                "type": "image/png",
                "purpose": purpose,
            }
            for purpose in ("any", "maskable")
            for size in SIZES
        ],
    }
    return Response(
        json.dumps(body, ensure_ascii=False),
        media_type="application/manifest+json",
        headers={"Cache-Control": "no-cache"},
    )


@router.get("/icon-{size}.png")
async def icon(ctx: PublicTenant, size: int, purpose: Purpose = "any") -> Response:
    if size not in SIZES:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Tamaño no disponible.")
    t = ctx.tenant
    png = await asyncio.to_thread(_render, t.name, t.brand_color, _logo_path(t), size, purpose)
    return Response(png, media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})


def _logo_path(t: Tenant) -> Path | None:
    """El archivo del logo, solo si es uno propio de la tienda guardado en `api/media`."""
    prefix = f"{URL_PREFIX}/{t.id}/"
    if not t.logo_url or not t.logo_url.startswith(prefix):
        return None
    name = t.logo_url.removeprefix(prefix)
    if "/" in name or "\\" in name or name.startswith("."):
        return None
    path = media_root() / str(t.id) / name
    return path if path.is_file() else None


def _rgb(hex_color: str) -> tuple[int, int, int]:
    h = hex_color.lstrip("#")
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def _luminance(rgb: tuple[int, int, int]) -> float:
    def ch(c: int) -> float:
        s = c / 255
        return s / 12.92 if s <= 0.03928 else ((s + 0.055) / 1.055) ** 2.4

    r, g, b = (ch(c) for c in rgb)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def _on_color(rgb: tuple[int, int, int]) -> str:
    """Blanco o tinta oscura, lo que contraste más con la marca (la misma regla que `onColor` en la web)."""
    lum = _luminance(rgb)
    white = 1.05 / (lum + 0.05)
    dark = (lum + 0.05) / (_luminance(_rgb(DARK_INK)) + 0.05)
    return "#FFFFFF" if white >= dark else DARK_INK


@lru_cache(maxsize=4)
def _font(px: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for candidate in ("DejaVuSans-Bold.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"):
        try:
            return ImageFont.truetype(candidate, px)
        except OSError:
            continue
    return ImageFont.load_default(size=px)


def _render(name: str, brand: str, logo: Path | None, size: int, purpose: str) -> bytes:
    color = _rgb(brand)
    img = Image.new("RGB", (size, size), color)
    # En «maskable» el sistema recorta el borde (círculo, gota…): el contenido va en la zona segura central.
    if logo is not None:
        with Image.open(logo) as src:
            mark = src.convert("RGBA")
        inner = round(size * 0.64) if purpose == "maskable" else size
        mark = mark.resize((inner, inner), Image.Resampling.LANCZOS)
        off = (size - inner) // 2
        img.paste(mark, (off, off), mark)  # un logo con transparencia queda sobre el color de la marca
    else:
        initial = next((c for c in name if c.isalnum()), "C").upper()
        font = _font(round(size * (0.42 if purpose == "maskable" else 0.56)))
        ink = _on_color(color)
        # La fuente de respaldo es delgada: un trazo del mismo color la engruesa sin otra dependencia.
        weight = round(size * 0.018)
        ImageDraw.Draw(img).text(
            (size / 2, size / 2), initial, font=font, fill=ink, anchor="mm", stroke_width=weight, stroke_fill=ink
        )
    out = BytesIO()
    img.save(out, "PNG", optimize=True)
    return out.getvalue()
