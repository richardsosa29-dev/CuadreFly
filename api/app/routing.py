"""Ruta de manejo entre el local y el cliente.

Se consulta un servidor OSRM (ROUTING_API_URL) o Mapbox (MAPBOX_TOKEN). Si no hay proveedor o falla,
se estima: línea recta × 1,35 a velocidad urbana. Un pedido nunca se frena por culpa del mapa.
"""

import json
import logging
import math
from dataclasses import asdict, dataclass
from typing import Any

import httpx

from . import events
from .config import settings

log = logging.getLogger(__name__)

URBAN_FACTOR = 1.35
URBAN_KMH = 22
TIMEOUT = 2.5
CACHE_SECONDS = 24 * 3600
# Tras una falla se estima durante un rato, para no hacer esperar a cada cliente el tiempo límite.
PAUSE_SECONDS = 60


@dataclass
class Route:
    distance_km: float
    duration_min: int
    geometry: dict[str, Any]  # GeoJSON LineString, en [lng, lat]
    estimated: bool


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = (
        math.sin((p2 - p1) / 2) ** 2
        + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lng2 - lng1) / 2) ** 2
    )
    return 2 * 6371.0088 * math.asin(math.sqrt(a))


def estimate(lat1: float, lng1: float, lat2: float, lng2: float) -> Route:
    km = haversine_km(lat1, lng1, lat2, lng2) * URBAN_FACTOR
    line = {"type": "LineString", "coordinates": [[lng1, lat1], [lng2, lat2]]}
    return Route(round(km, 2), max(1, round(km / URBAN_KMH * 60)), line, True)


def _provider() -> tuple[str, dict[str, str]] | None:
    params = {"overview": "full", "geometries": "geojson"}
    if settings.mapbox_token:
        url = "https://api.mapbox.com/directions/v5/mapbox/driving"
        return url, {**params, "access_token": settings.mapbox_token}
    if settings.routing_api_url:
        return settings.routing_api_url.rstrip("/") + "/route/v1/driving", params
    return None


async def _cache_get(key: str) -> str | None:
    try:
        return await events.redis().get(key)
    except Exception:  # noqa: BLE001 - sin Redis se consulta igual
        return None


async def _cache_set(key: str, value: str, seconds: int) -> None:
    try:
        await events.redis().set(key, value, ex=seconds)
    except Exception:  # noqa: BLE001
        pass


async def route(lat1: float, lng1: float, lat2: float, lng2: float) -> Route:
    provider = _provider()
    if provider is None:
        return estimate(lat1, lng1, lat2, lng2)
    # 5 decimales ≈ 1 m: el proveedor no recibe nada más que dos puntos.
    points = f"{lng1:.5f},{lat1:.5f};{lng2:.5f},{lat2:.5f}"
    key = f"route:{points}"
    if cached := await _cache_get(key):
        return Route(**json.loads(cached))
    if await _cache_get("route:pausa"):
        return estimate(lat1, lng1, lat2, lng2)
    url, params = provider
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT, headers={"User-Agent": "delivery-routing/1.0"}) as client:
            r = await client.get(f"{url}/{points}", params=params)
        # NoRoute y NoSegment son respuestas válidas (400): ese punto no está en una calle.
        body = r.json()
        if body.get("code") in ("NoRoute", "NoSegment"):
            return estimate(lat1, lng1, lat2, lng2)
        r.raise_for_status()
        best = body["routes"][0]
        found = Route(
            distance_km=round(best["distance"] / 1000, 2),
            duration_min=max(1, math.ceil(best["duration"] / 60)),
            geometry={"type": "LineString", "coordinates": best["geometry"]["coordinates"]},
            estimated=False,
        )
    except (httpx.HTTPError, KeyError, IndexError, TypeError, ValueError) as exc:
        # Solo el tipo: el mensaje de httpx trae la URL, con el token y la ubicación del cliente.
        log.warning("Sin ruta del proveedor (%s): se estima la distancia", type(exc).__name__)
        await _cache_set("route:pausa", "1", PAUSE_SECONDS)
        return estimate(lat1, lng1, lat2, lng2)
    await _cache_set(key, json.dumps(asdict(found)), CACHE_SECONDS)
    return found
