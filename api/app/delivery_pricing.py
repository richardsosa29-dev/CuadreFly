"""Tarifa de delivery por la ruta real hasta el pin del cliente.

    precio = max(mínimo, (base + km adicionales + minutos + polígono) × factor − subsidio)
    factor = 1 + demanda + lluvia + noche

Todo en céntimos enteros de $. La cotización se firma y vale 5 minutos: el pedido cobra exactamente
lo que el cliente vio, y el navegador no puede cambiarlo.
"""

import math
import uuid
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Literal

import h3
import jwt
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import func, select

from .config import settings
from .geo import H3_RES, Point
from .hours import TZ, in_window
from .models import DeliveryPricing, Order
from .plans import has
from .routing import Route, haversine_km, route
from .tenancy import TenantContext
from .tracking import active_riders

QUOTE_MINUTES = 5
_AUDIENCE = "delivery-quote"
# Pedidos que cuentan para la demanda: los que siguen abiertos y son recientes.
_OPEN = ("new", "preparing", "ready", "on_the_way")
SURGE_WINDOW = timedelta(minutes=45)

NO_COVERAGE = "Aún no llegamos hasta ahí. Mueve el pin o cambia a pick-up."


# --- Polígonos --------------------------------------------------------------------


class ZoneRule(BaseModel):
    """Qué pasa dentro de un polígono. dead_zone: el motorizado vuelve vacío y se compensa el regreso."""

    name: str = Field(min_length=1, max_length=80)
    kind: Literal["blocked", "surcharge", "dead_zone"]
    surcharge_usd_cents: int = Field(default=0, ge=0, le=50_00)
    return_pct: int = Field(default=50, ge=0, le=100)


class Polygon(BaseModel):
    type: Literal["Polygon"]
    coordinates: list[list[tuple[float, float]]] = Field(min_length=1, max_length=5)

    @model_validator(mode="after")
    def _rings(self) -> "Polygon":
        for ring in self.coordinates:
            if not 4 <= len(ring) <= 101 or ring[0] != ring[-1]:
                raise ValueError("Cada zona del mapa necesita entre 3 y 100 puntos y cerrar donde empezó.")
            if any(not (-180 <= x <= 180 and -90 <= y <= 90) for x, y in ring):
                raise ValueError("Una zona del mapa tiene puntos fuera del planeta.")
        return self


class ZoneFeature(BaseModel):
    type: Literal["Feature"] = "Feature"
    properties: ZoneRule
    geometry: Polygon


class ZoneCollection(BaseModel):
    type: Literal["FeatureCollection"] = "FeatureCollection"
    features: list[ZoneFeature] = Field(default_factory=list, max_length=20)


def _in_ring(x: float, y: float, ring: list[tuple[float, float]]) -> bool:
    inside = False
    for (x1, y1), (x2, y2) in zip(ring, ring[1:], strict=False):
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


def contains(polygon: Polygon, p: Point) -> bool:
    outer, *holes = polygon.coordinates
    return _in_ring(p.lng, p.lat, outer) and not any(_in_ring(p.lng, p.lat, h) for h in holes)


# --- Configuración ----------------------------------------------------------------


async def load(ctx: TenantContext) -> DeliveryPricing | None:
    return (await ctx.session.execute(ctx.select(DeliveryPricing))).scalar_one_or_none()


def is_active(ctx: TenantContext, cfg: DeliveryPricing | None) -> bool:
    return (
        cfg is not None
        and cfg.mode == "route"
        and cfg.store_lat is not None
        and cfg.store_lng is not None
        and has(ctx.tenant, "gps")
    )


async def active(ctx: TenantContext) -> DeliveryPricing | None:
    """La configuración si la tienda cobra por ruta; None si sigue por zonas."""
    cfg = await load(ctx)
    return cfg if is_active(ctx, cfg) else None


# --- Cálculo ----------------------------------------------------------------------


@dataclass
class Breakdown:
    """Cada parte del precio. Las partes suman exactamente `fee_usd_cents`."""

    fee_usd_cents: int = 0
    base_usd_cents: int = 0
    distance_usd_cents: int = 0
    time_usd_cents: int = 0
    zone_usd_cents: int = 0
    zone_name: str | None = None
    dynamic_usd_cents: int = 0
    surge_multiplier: float = 1.0
    rain_pct: int = 0
    night_pct: int = 0
    factor: float = 1.0
    subsidy_usd_cents: int = 0
    minimum_usd_cents: int = 0  # lo que se suma para llegar a la tarifa mínima

    @property
    def gross_usd_cents(self) -> int:
        """Lo que vale la carrera sin el subsidio de la tienda: de aquí sale la ganancia del motorizado."""
        raised = (
            self.base_usd_cents + self.distance_usd_cents + self.time_usd_cents + self.zone_usd_cents + self.dynamic_usd_cents
        )
        return max(raised, self.fee_usd_cents)


@dataclass
class DeliveryQuote:
    covered: bool
    origin: tuple[float, float] = (0.0, 0.0)  # lat, lng del local
    problem: str | None = None
    route: Route | None = None
    breakdown: Breakdown = field(default_factory=Breakdown)
    h3_origin: str = ""
    h3_dest: str = ""


def _cents(value: Decimal) -> int:
    return int(value.quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def surge_multiplier(load_: float, from_orders: int, max_pct: int) -> float:
    """Sube suave desde 1 y se acerca al tope sin pasarlo, en pasos de 0,05."""
    if load_ <= from_orders or max_pct <= 0:
        return 1.0
    extra = max_pct / 100 * (1 - math.exp(-(load_ - from_orders) / max(from_orders, 1)))
    return round(1 + round(extra * 20) / 20, 2)


def price(
    cfg: DeliveryPricing, km: float, minutes: int, zone: ZoneRule | None, surge: float, rain_pct: int, night_pct: int
) -> Breakdown:
    distance = Decimal(str(km))
    extra_km = max(Decimal(0), distance - Decimal(cfg.included_km))
    b = Breakdown(
        base_usd_cents=cfg.base_fee_usd_cents,
        distance_usd_cents=_cents(extra_km * cfg.cost_per_km_usd_cents),
        time_usd_cents=minutes * cfg.cost_per_min_usd_cents,
        surge_multiplier=surge,
        rain_pct=rain_pct,
        night_pct=night_pct,
    )
    if zone is not None:
        b.zone_name = zone.name
        b.zone_usd_cents = zone.surcharge_usd_cents
        if zone.kind == "dead_zone":
            b.zone_usd_cents += _cents(distance * cfg.cost_per_km_usd_cents * zone.return_pct / 100)
    subtotal = b.base_usd_cents + b.distance_usd_cents + b.time_usd_cents + b.zone_usd_cents
    factor = Decimal(str(surge)) + Decimal(rain_pct + night_pct) / 100
    b.factor = float(factor)
    raised = _cents(subtotal * factor)
    b.dynamic_usd_cents = raised - subtotal
    b.subsidy_usd_cents = cfg.commercial_subsidy_usd_cents
    after = raised - cfg.commercial_subsidy_usd_cents
    b.fee_usd_cents = max(cfg.min_fee_usd_cents, after)
    b.minimum_usd_cents = b.fee_usd_cents - after
    return b


async def nearby_load(ctx: TenantContext, cell: str, now: datetime) -> float:
    """Pedidos abiertos de esta tienda hacia el mismo hexágono, más la mitad de los que van a los vecinos.
    Todos salen del mismo local, así que lo que concentra la demanda es el destino."""
    cells = h3.grid_disk(cell, 1)
    rows = await ctx.session.execute(
        select(Order.h3_dest, func.count())
        .where(
            Order.tenant_id == ctx.tenant_id,
            Order.h3_dest.in_(cells),
            Order.status.in_(_OPEN),
            Order.created_at >= now - SURGE_WINDOW,
        )
        .group_by(Order.h3_dest)
    )
    return sum(n if c == cell else n / 2 for c, n in rows)


async def available_riders(ctx: TenantContext, origin: str, dest: str) -> int:
    """Motorizados transmitiendo a unos 3 km del local o del destino. Más oferta baja el recargo por demanda;
    si ninguno transmite, cuenta como uno: nunca lo sube."""
    return await active_riders(ctx.tenant_id, set(h3.grid_disk(origin, 3)) | set(h3.grid_disk(dest, 3)))


async def calculate(
    ctx: TenantContext, cfg: DeliveryPricing, dest: Point, scheduled_for: datetime | None = None, now: datetime | None = None
) -> DeliveryQuote:
    assert cfg.store_lat is not None and cfg.store_lng is not None
    now = (now or datetime.now(TZ)).astimezone(TZ)
    q = DeliveryQuote(
        covered=False,
        origin=(cfg.store_lat, cfg.store_lng),
        h3_origin=h3.latlng_to_cell(cfg.store_lat, cfg.store_lng, H3_RES),
        h3_dest=h3.latlng_to_cell(dest.lat, dest.lng, H3_RES),
    )
    # Lo que se puede descartar sin consultar la ruta.
    if haversine_km(cfg.store_lat, cfg.store_lng, dest.lat, dest.lng) > float(cfg.max_delivery_radius_km):
        q.problem = NO_COVERAGE
        return q
    zones = ZoneCollection.model_validate(cfg.delivery_zones_geojson or {})
    hits = [f.properties for f in zones.features if contains(f.geometry, dest)]
    if any(z.kind == "blocked" for z in hits):
        q.problem = NO_COVERAGE
        return q

    q.route = await route(cfg.store_lat, cfg.store_lng, dest.lat, dest.lng)
    surge = 1.0
    # Un pedido programado no paga la demanda ni la lluvia de ahora.
    if cfg.surge_enabled and scheduled_for is None:
        load_ = await nearby_load(ctx, q.h3_dest, now) / max(1, await available_riders(ctx, q.h3_origin, q.h3_dest))
        surge = surge_multiplier(load_, cfg.surge_from_orders, cfg.surge_max_pct)
    rain = cfg.rain_surcharge_pct if cfg.rain_active and scheduled_for is None else 0
    when = (scheduled_for or now).astimezone(TZ).time()
    night = cfg.night_surcharge_pct if in_window(when, cfg.night_from, cfg.night_to) else 0

    def with_zone(zone: ZoneRule | None) -> Breakdown:
        return price(cfg, q.route.distance_km, q.route.duration_min, zone, surge, rain, night)  # type: ignore[union-attr]

    # Si el pin cae en varios polígonos se cobra uno solo, el de mayor recargo.
    q.breakdown = max((with_zone(z) for z in hits), key=lambda b: b.zone_usd_cents, default=with_zone(None))
    q.covered = True
    return q


# --- Cotización firmada --------------------------------------------------------------


def _claims(tenant_id: uuid.UUID, dest: Point, scheduled_for: datetime | None) -> dict[str, Any]:
    return {
        "tid": str(tenant_id),
        "lat": dest.lat,
        "lng": dest.lng,
        "when": scheduled_for.astimezone(UTC).isoformat() if scheduled_for else None,
    }


def sign(
    tenant_id: uuid.UUID, dest: Point, scheduled_for: datetime | None, q: DeliveryQuote, now: datetime | None = None
) -> tuple[str, datetime]:
    assert q.route is not None
    expires = (now or datetime.now(UTC)) + timedelta(minutes=QUOTE_MINUTES)
    payload = {
        **_claims(tenant_id, dest, scheduled_for),
        "km": q.route.distance_km,
        "min": q.route.duration_min,
        "est": q.route.estimated,
        "b": asdict(q.breakdown),
        "aud": _AUDIENCE,
        "exp": expires,
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm="HS256"), expires


@dataclass
class SignedPrice:
    distance_km: float
    duration_min: int
    breakdown: Breakdown


def verify(token: str, tenant_id: uuid.UUID, dest: Point, scheduled_for: datetime | None) -> SignedPrice | None:
    """El precio firmado, si es de esta tienda, este pin y esta hora, y no ha vencido."""
    try:
        data = jwt.decode(
            token, settings.jwt_secret, algorithms=["HS256"], audience=_AUDIENCE, options={"require": ["exp", "aud"]}
        )
        if any(data[k] != v for k, v in _claims(tenant_id, dest, scheduled_for).items()):
            return None
        return SignedPrice(data["km"], data["min"], Breakdown(**data["b"]))
    except (jwt.PyJWTError, KeyError, TypeError):
        return None
