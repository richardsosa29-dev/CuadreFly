"""Delivery por GPS: ajustes en el panel, enlace del motorizado y su posición."""

import math
import uuid
from dataclasses import asdict
from datetime import datetime, time, timedelta
from typing import Annotated, Literal

import h3
from fastapi import APIRouter, Depends, Header, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import delivery_pricing, tracking
from ..config import settings
from ..db import get_session
from ..delivery_pricing import H3_RES, Point, ZoneCollection
from ..hours import TZ
from ..models import AuditEvent, DeliveryPricing, Order, Tenant
from ..money import usd_to_bs_cents
from ..orders import format_phone, map_link
from ..plans import require
from ..ratelimit import count
from ..rates import current_rate
from ..tenancy import CASHIERS, MANAGERS, PanelTenant, TenantContext

router = APIRouter(tags=["delivery por GPS"])

_ONLY_MANAGERS = "Solo el dueño o el gerente pueden cambiar los ajustes de la tienda."
_NEEDS_PLAN = "El delivery por GPS viene con el plan Crece."


# --- Ajustes ------------------------------------------------------------------------


class PricingIn(BaseModel):
    mode: Literal["zones", "route"]
    store: Point | None = None
    base_fee_usd_cents: int = Field(ge=0, le=100_00)
    min_fee_usd_cents: int = Field(ge=0, le=100_00)
    included_km: float = Field(ge=0, le=30)
    cost_per_km_usd_cents: int = Field(ge=0, le=20_00)
    cost_per_min_usd_cents: int = Field(ge=0, le=5_00)
    max_delivery_radius_km: float = Field(ge=0.5, le=30)
    commercial_subsidy_usd_cents: int = Field(ge=0, le=50_00)
    rain_active: bool
    rain_surcharge_pct: int = Field(ge=0, le=100)
    night_surcharge_pct: int = Field(ge=0, le=100)
    night_from: time
    night_to: time
    surge_enabled: bool
    surge_from_orders: int = Field(ge=1, le=200)
    surge_max_pct: int = Field(ge=0, le=100)
    zones: ZoneCollection


class PreviewIn(BaseModel):
    config: PricingIn
    dropoff: Point


class PreviewOut(BaseModel):
    covered: bool
    problem: str | None
    distance_km: float | None = None
    duration_min: int | None = None
    estimated: bool = False
    route: dict | None = None
    fee_usd_cents: int | None = None
    fee_bs_cents: int | None = None
    breakdown: dict | None = None
    hexagon: dict


def _manager(ctx: TenantContext) -> None:
    ctx.require_role(MANAGERS, _ONLY_MANAGERS)


def _apply(cfg: DeliveryPricing, data: PricingIn) -> DeliveryPricing:
    for name in (
        "mode", "base_fee_usd_cents", "min_fee_usd_cents", "cost_per_km_usd_cents", "cost_per_min_usd_cents",
        "included_km", "max_delivery_radius_km", "commercial_subsidy_usd_cents", "rain_active", "rain_surcharge_pct",
        "night_surcharge_pct", "night_from", "night_to", "surge_enabled", "surge_from_orders", "surge_max_pct",
    ):  # fmt: skip
        setattr(cfg, name, getattr(data, name))
    cfg.store_lat = data.store.lat if data.store else None
    cfg.store_lng = data.store.lng if data.store else None
    cfg.store_h3 = h3.latlng_to_cell(data.store.lat, data.store.lng, H3_RES) if data.store else None
    cfg.delivery_zones_geojson = data.zones.model_dump(mode="json")
    return cfg


def _pricing_out(cfg: DeliveryPricing | None) -> PricingIn:
    if cfg is None:
        # Punto de partida para una tienda nueva: los mismos valores que propone la tabla.
        columns = DeliveryPricing.__table__.c
        cfg = DeliveryPricing(
            **{c.name: c.default.arg for c in columns if c.default is not None and not callable(c.default.arg)}
        )
        cfg.delivery_zones_geojson = {}
    return PricingIn(
        mode=cfg.mode,  # type: ignore[arg-type]
        store=Point(lat=cfg.store_lat, lng=cfg.store_lng) if cfg.store_lat is not None else None,
        zones=ZoneCollection.model_validate(cfg.delivery_zones_geojson or {}),
        **{
            name: getattr(cfg, name)
            for name in PricingIn.model_fields
            if name not in ("mode", "store", "zones")
        },
    )


@router.get("/api/panel/{slug}/settings/delivery/pricing", response_model=PricingIn)
async def get_pricing(ctx: PanelTenant) -> PricingIn:
    _manager(ctx)
    return _pricing_out(await delivery_pricing.load(ctx))


@router.put("/api/panel/{slug}/settings/delivery/pricing", response_model=PricingIn)
async def put_pricing(ctx: PanelTenant, data: PricingIn) -> PricingIn:
    _manager(ctx)
    require(ctx.tenant, "gps", _NEEDS_PLAN)
    if data.mode == "route" and data.store is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Marca en el mapa dónde queda tu local.")
    cfg = await delivery_pricing.load(ctx) or ctx.add(DeliveryPricing())
    _apply(cfg, data)
    ctx.session.add(
        AuditEvent(
            tenant_id=ctx.tenant_id,
            actor_user_id=ctx.user_id,
            action="store.delivery_pricing_updated",
            data={"mode": data.mode, "polygons": len(data.zones.features), "rain": data.rain_active},
        )
    )
    await ctx.session.commit()
    return _pricing_out(cfg)


def _hexagon(cell: str, **properties: float | int | str) -> dict:
    ring = [[round(lng, 6), round(lat, 6)] for lat, lng in h3.cell_to_boundary(cell)]
    return {
        "type": "Feature",
        "properties": {"h3": cell, **properties},
        "geometry": {"type": "Polygon", "coordinates": [[*ring, ring[0]]]},
    }


@router.post("/api/panel/{slug}/settings/delivery/preview", response_model=PreviewOut)
async def preview(ctx: PanelTenant, data: PreviewIn) -> PreviewOut:
    """Cuánto costaría el delivery hasta un punto con lo que hay en pantalla, aunque no se haya guardado."""
    _manager(ctx)
    require(ctx.tenant, "gps", _NEEDS_PLAN)
    if data.config.store is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Marca primero dónde queda tu local.")
    if await count(f"routeq:panel:{ctx.tenant_id}", 60) > 120:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Probaste muchos puntos seguidos. Espera un minuto.")
    cfg = _apply(DeliveryPricing(), data.config)  # suelto: no se guarda
    q = await delivery_pricing.calculate(ctx, cfg, data.dropoff)
    out = PreviewOut(covered=q.covered, problem=q.problem, hexagon=_hexagon(q.h3_dest))
    if q.covered and q.route is not None:
        rate = await current_rate(ctx.session, datetime.now(TZ).date())
        out.distance_km, out.duration_min = q.route.distance_km, q.route.duration_min
        out.estimated, out.route = q.route.estimated, q.route.geometry
        out.fee_usd_cents = q.breakdown.fee_usd_cents
        out.fee_bs_cents = usd_to_bs_cents(q.breakdown.fee_usd_cents, rate.rate)
        out.breakdown = asdict(q.breakdown)
    return out


@router.get("/api/panel/{slug}/settings/delivery/demand")
async def demand(
    ctx: PanelTenant,
    lat: Annotated[float, Query(ge=-90, le=90)],
    lng: Annotated[float, Query(ge=-180, le=180)],
    radius_km: Annotated[float, Query(ge=0.5, le=30)] = 8,
) -> dict:
    """Malla H3 alrededor del local: pedidos abiertos ahora y de los últimos 30 días en cada hexágono."""
    _manager(ctx)
    require(ctx.tenant, "gps", _NEEDS_PLAN)
    now = datetime.now(TZ)
    is_open = case((Order.status.in_(("new", "preparing", "ready", "on_the_way")), 1), else_=0)
    rows = await ctx.session.execute(
        select(Order.h3_dest, func.count(), func.sum(is_open))
        .where(
            Order.tenant_id == ctx.tenant_id,
            Order.h3_dest.is_not(None),
            Order.status != "cancelled",
            Order.created_at >= now - timedelta(days=30),
        )
        .group_by(Order.h3_dest)
    )
    counts = {cell: (int(total), int(active)) for cell, total, active in rows}
    # Un anillo de H3 avanza unos 0,92 km. Con radios grandes se dibuja hasta 12 anillos (469 celdas).
    rings = min(12, math.ceil(radius_km / 0.92))
    cells = set(h3.grid_disk(h3.latlng_to_cell(lat, lng, H3_RES), rings)) | set(counts)
    features = [
        _hexagon(cell, total=counts.get(cell, (0, 0))[0], active=counts.get(cell, (0, 0))[1]) for cell in sorted(cells)
    ]
    return {"type": "FeatureCollection", "features": features}


# --- Motorizado -----------------------------------------------------------------------


class DriverLink(BaseModel):
    path: str
    order: tracking.OrderMap
    # En la laptop el panel ofrece simular el recorrido.
    simulator: bool


class DriverView(BaseModel):
    number: int
    status: str
    store_name: str
    customer_name: str
    customer_phone: str
    address: str | None
    notes: str | None
    map_url: str | None
    map: tracking.OrderMap


class PositionIn(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    heading: float | None = Field(default=None, ge=0, le=360)


@router.post("/api/panel/{slug}/orders/{order_id}/driver-link", response_model=DriverLink)
async def driver_link(ctx: PanelTenant, order_id: uuid.UUID) -> DriverLink:
    """Enlace para el motorizado. Va detrás de «#»: así no queda en los registros de los servidores."""
    ctx.require_role(CASHIERS, "El enlace del motorizado lo dan el dueño, el gerente o la caja.")
    order = await ctx.get_or_404(Order, order_id, "Ese pedido no existe.")
    view = tracking.order_map(order)
    if view is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "Este pedido no tiene un delivery por GPS abierto.")
    return DriverLink(
        path=f"/moto#{tracking.driver_token(order)}",
        order=view,
        simulator=settings.is_dev and settings.r4_mode == "simulator",
    )


async def driver_order(
    session: Annotated[AsyncSession, Depends(get_session)],
    x_driver_token: Annotated[str, Header(max_length=1000)] = "",
) -> tuple[Order, Tenant]:
    order_id = tracking.read_driver_token(x_driver_token)
    order = await session.get(Order, order_id) if order_id else None
    if order is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Este enlace ya no sirve. Pide uno nuevo al restaurante.")
    tenant = await session.get(Tenant, order.tenant_id)
    if tenant is None or tenant.status == "suspended" or tracking.order_map(order) is None:
        raise HTTPException(status.HTTP_410_GONE, "Este pedido ya se cerró. Gracias por la entrega.")
    return order, tenant


DriverOrder = Annotated[tuple[Order, Tenant], Depends(driver_order)]


@router.get("/api/driver/order", response_model=DriverView)
async def driver_view(found: DriverOrder) -> DriverView:
    order, tenant = found
    view = tracking.order_map(order)
    assert view is not None
    return DriverView(
        number=order.number,
        status=order.status,
        store_name=tenant.name,
        customer_name=order.customer_name,
        customer_phone=format_phone(order.customer_phone),
        address=order.address,
        notes=order.notes,
        map_url=map_link(order),
        map=view,
    )


@router.post("/api/driver/location", status_code=status.HTTP_204_NO_CONTENT)
async def driver_location(
    found: DriverOrder, data: PositionIn, session: Annotated[AsyncSession, Depends(get_session)]
) -> None:
    order, _ = found
    if order.status != "on_the_way":
        raise HTTPException(status.HTTP_409_CONFLICT, "El restaurante todavía no marca que saliste.")
    if await count(f"driver:{order.id}", 60) > 60:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Demasiadas posiciones seguidas.")
    await tracking.move_driver(session, order, data.lat, data.lng, data.heading)
