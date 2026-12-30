"""Ajustes de la tienda desde el panel: «Mi tienda» (identidad) y «Entrega y horarios».

Solo el dueño, el gerente o el superadmin los cambian. Cada cambio queda en la auditoría.
"""

import re
import uuid
from datetime import time
from typing import Any, Literal

from fastapi import APIRouter, File, HTTPException, UploadFile, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import delete, exists, select

from .. import delivery_pricing
from ..media import Kind, delete_image, save_image
from ..models import AuditEvent, BusinessHours, DeliveryZone, Order
from ..orders import format_phone, normalize_phone
from ..plans import has
from ..settlement import CommissionKind
from ..tenancy import MANAGERS, PanelTenant, TenantContext

router = APIRouter(prefix="/api/panel/{slug}/settings", tags=["ajustes"])

COLOR_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")
_ONLY_MANAGERS = "Solo el dueño o el gerente pueden cambiar los ajustes de la tienda."


# --- Mi tienda --------------------------------------------------------------


class Identity(BaseModel):
    slug: str
    name: str
    tagline: str | None
    brand_color: str
    template: str
    logo_url: str | None
    cover_url: str | None


class IdentityPatch(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=120)
    tagline: str | None = Field(default=None, max_length=160)
    brand_color: str | None = None
    template: Literal["carta", "mostrador", "brasa", "vitrina"] | None = None

    @field_validator("brand_color")
    @classmethod
    def _color(cls, v: str | None) -> str | None:
        if v is not None and not COLOR_RE.match(v):
            raise ValueError("El color debe tener el formato #RRGGBB.")
        return v.upper() if v else v


def _identity(ctx: TenantContext) -> Identity:
    t = ctx.tenant
    return Identity(
        slug=t.slug,
        name=t.name,
        tagline=t.tagline,
        brand_color=t.brand_color,
        template=t.template,
        logo_url=t.logo_url,
        cover_url=t.cover_url,
    )


def _audit(ctx: TenantContext, action: str, data: dict[str, Any]) -> None:
    ctx.session.add(AuditEvent(tenant_id=ctx.tenant_id, actor_user_id=ctx.user_id, action=action, data=data))


@router.get("/identity", response_model=Identity)
async def get_identity(ctx: PanelTenant) -> Identity:
    ctx.require_role(MANAGERS, _ONLY_MANAGERS)
    return _identity(ctx)


@router.patch("/identity", response_model=Identity)
async def patch_identity(ctx: PanelTenant, data: IdentityPatch) -> Identity:
    ctx.require_role(MANAGERS, _ONLY_MANAGERS)
    changed = data.model_dump(exclude_unset=True)
    if "name" in changed:
        name = (data.name or "").strip()
        if len(name) < 2:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Escribe el nombre de la tienda.")
        ctx.tenant.name = name
    if "tagline" in changed:
        ctx.tenant.tagline = (data.tagline or "").strip() or None
    if "brand_color" in changed and data.brand_color:
        ctx.tenant.brand_color = data.brand_color
    if "template" in changed and data.template:
        ctx.tenant.template = data.template
    _audit(ctx, "store.identity_updated", {"fields": sorted(changed)})
    await ctx.session.commit()
    return _identity(ctx)


@router.post("/identity/{kind}", response_model=Identity)
async def upload_image(ctx: PanelTenant, kind: Kind, file: UploadFile = File(...)) -> Identity:
    ctx.require_role(MANAGERS, _ONLY_MANAGERS)
    url = await save_image(ctx.tenant_id, kind, file)
    old = ctx.tenant.logo_url if kind == "logo" else ctx.tenant.cover_url
    if kind == "logo":
        ctx.tenant.logo_url = url
    else:
        ctx.tenant.cover_url = url
    _audit(ctx, f"store.{kind}_uploaded", {})
    await ctx.session.commit()
    delete_image(ctx.tenant_id, old)
    return _identity(ctx)


@router.delete("/identity/{kind}", response_model=Identity)
async def remove_image(ctx: PanelTenant, kind: Kind) -> Identity:
    ctx.require_role(MANAGERS, _ONLY_MANAGERS)
    old = ctx.tenant.logo_url if kind == "logo" else ctx.tenant.cover_url
    if kind == "logo":
        ctx.tenant.logo_url = None
    else:
        ctx.tenant.cover_url = None
    _audit(ctx, f"store.{kind}_removed", {})
    await ctx.session.commit()
    delete_image(ctx.tenant_id, old)
    return _identity(ctx)


# --- Entrega y horarios --------------------------------------------------------


class ZoneIn(BaseModel):
    id: uuid.UUID | None = None
    name: str = Field(min_length=1, max_length=80)
    fee_usd_cents: int = Field(ge=0, le=100_00)
    eta_minutes: int = Field(ge=5, le=240)
    is_active: bool = True


class ZoneOut(ZoneIn):
    id: uuid.UUID  # type: ignore[assignment]


class HoursIn(BaseModel):
    weekday: int = Field(ge=0, le=6)  # 0 = lunes
    opens_at: time
    closes_at: time


class DeliverySettings(BaseModel):
    accepting_orders: bool
    delivery_enabled: bool
    pickup_enabled: bool
    scheduling_enabled: bool
    prep_minutes: int = Field(ge=5, le=180)
    min_order_usd_cents: int = Field(ge=0, le=1000_00)
    free_delivery_from_usd_cents: int | None = Field(default=None, ge=0, le=1000_00)
    slot_minutes: Literal[15, 20, 30, 45, 60]
    slot_capacity: int = Field(ge=1, le=100)
    schedule_days_ahead: int = Field(ge=1, le=14)
    whatsapp: str | None = Field(default=None, max_length=20)
    address: str | None = Field(default=None, max_length=300)
    delivery_pin_enabled: bool = False
    # Comisión de la tienda por entrega (settlement.py). Sin enviarla, no cambia.
    rider_commission_kind: CommissionKind | None = None
    rider_commission_value: int | None = Field(default=None, ge=0, le=100_00)
    zones: list[ZoneIn] = Field(max_length=30)
    hours: list[HoursIn] = Field(max_length=28)


class DeliveryOut(DeliverySettings):
    zones: list[ZoneOut]  # type: ignore[assignment]
    # Lo que no se pudo hacer tal cual (por ejemplo, una zona con pedidos no se borra).
    notes: list[str] = []


async def _delivery(ctx: TenantContext, notes: list[str] | None = None) -> DeliveryOut:
    t = ctx.tenant
    zones = (await ctx.session.execute(ctx.select(DeliveryZone).order_by(DeliveryZone.position))).scalars().all()
    hours = (
        (await ctx.session.execute(ctx.select(BusinessHours).order_by(BusinessHours.weekday, BusinessHours.opens_at)))
        .scalars()
        .all()
    )
    return DeliveryOut(
        accepting_orders=t.accepting_orders,
        delivery_enabled=t.delivery_enabled,
        pickup_enabled=t.pickup_enabled,
        scheduling_enabled=t.scheduling_enabled,
        prep_minutes=t.prep_minutes,
        min_order_usd_cents=t.min_order_usd_cents,
        free_delivery_from_usd_cents=t.free_delivery_from_usd_cents,
        slot_minutes=t.slot_minutes if t.slot_minutes in (15, 20, 30, 45, 60) else 30,  # type: ignore[arg-type]
        slot_capacity=t.slot_capacity,
        schedule_days_ahead=t.schedule_days_ahead,
        whatsapp=format_phone(t.whatsapp) if t.whatsapp else None,
        address=t.address,
        delivery_pin_enabled=t.delivery_pin_enabled,
        rider_commission_kind=t.rider_commission_kind,  # type: ignore[arg-type]
        rider_commission_value=t.rider_commission_value,
        zones=[
            ZoneOut(id=z.id, name=z.name, fee_usd_cents=z.fee_usd_cents, eta_minutes=z.eta_minutes, is_active=z.is_active)
            for z in zones
        ],
        hours=[HoursIn(weekday=h.weekday, opens_at=h.opens_at, closes_at=h.closes_at) for h in hours],
        notes=notes or [],
    )


def _check(data: DeliverySettings, by_route: bool) -> str | None:
    """Reglas que cruzan campos. Devuelve el primer problema en palabras del dueño."""
    if not data.delivery_enabled and not data.pickup_enabled:
        return "Activa al menos delivery o pick-up: si no, nadie puede pedir."
    # Con la tarifa por ruta las zonas son solo un respaldo: puede no haber ninguna.
    if data.delivery_enabled and not by_route and not any(z.is_active for z in data.zones):
        return "Para ofrecer delivery necesitas al menos una zona activa."
    names = [z.name.strip().lower() for z in data.zones]
    if len(names) != len(set(names)):
        return "Hay dos zonas con el mismo nombre."
    by_day: dict[int, list[HoursIn]] = {}
    for h in data.hours:
        if h.opens_at >= h.closes_at:
            return "En el horario, la hora de cierre debe ser después de la de apertura (sin pasar de medianoche)."
        by_day.setdefault(h.weekday, []).append(h)
    for ranges in by_day.values():
        ranges.sort(key=lambda r: r.opens_at)
        for a, b in zip(ranges, ranges[1:], strict=False):
            if b.opens_at < a.closes_at:
                return "Hay dos horarios que se cruzan el mismo día."
    return None


@router.get("/delivery", response_model=DeliveryOut)
async def get_delivery(ctx: PanelTenant) -> DeliveryOut:
    ctx.require_role(MANAGERS, _ONLY_MANAGERS)
    return await _delivery(ctx)


@router.put("/delivery", response_model=DeliveryOut)
async def put_delivery(ctx: PanelTenant, data: DeliverySettings) -> DeliveryOut:
    ctx.require_role(MANAGERS, _ONLY_MANAGERS)
    problem = _check(data, by_route=await delivery_pricing.active(ctx) is not None)
    if problem:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, problem)
    whatsapp = None
    if data.whatsapp and data.whatsapp.strip():
        whatsapp = normalize_phone(data.whatsapp)
        if whatsapp is None:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "El WhatsApp debe ser un número venezolano, por ejemplo 0414-555-1234.",
            )

    t = ctx.tenant
    t.accepting_orders = data.accepting_orders
    t.delivery_enabled = data.delivery_enabled
    t.pickup_enabled = data.pickup_enabled
    t.scheduling_enabled = data.scheduling_enabled
    t.prep_minutes = data.prep_minutes
    t.min_order_usd_cents = data.min_order_usd_cents
    t.free_delivery_from_usd_cents = data.free_delivery_from_usd_cents or None
    t.slot_minutes = data.slot_minutes
    t.slot_capacity = data.slot_capacity
    t.schedule_days_ahead = data.schedule_days_ahead
    t.whatsapp = whatsapp
    t.delivery_pin_enabled = data.delivery_pin_enabled
    if data.rider_commission_kind is not None:
        rule = (data.rider_commission_kind, data.rider_commission_value or 0)
        if rule != (t.rider_commission_kind, t.rider_commission_value):
            _audit(ctx, "store.rider_commission_changed", {"kind": rule[0], "value": rule[1]})
        t.rider_commission_kind, t.rider_commission_value = rule
    t.address = (data.address or "").strip() or None

    # Zonas: se actualizan las que vienen; las que faltan se borran, salvo que tengan pedidos
    # (entonces quedan pausadas, para no romper el historial).
    # Sin delivery por zonas en el plan queda activa solo la primera; las demás, pausadas.
    notes: list[str] = []
    paused: list[str] = []
    if not has(t, "zones"):
        for z in [z for z in data.zones if z.is_active][1:]:
            z.is_active = False
            paused.append(z.name.strip())
    if paused:
        notes.append(f"Tu plan incluye una tarifa de delivery: quedaron pausadas {', '.join(paused)}.")
    current = {z.id: z for z in (await ctx.session.execute(ctx.select(DeliveryZone))).scalars().all()}
    keep: set[uuid.UUID] = set()
    for i, z in enumerate(data.zones):
        zone = current.get(z.id) if z.id else None
        if zone is None:
            zone = ctx.add(DeliveryZone())
        else:
            keep.add(zone.id)
        zone.name = z.name.strip()
        zone.fee_usd_cents = z.fee_usd_cents
        zone.eta_minutes = z.eta_minutes
        zone.is_active = z.is_active
        zone.position = i
    for zone_id, zone in current.items():
        if zone_id in keep:
            continue
        used = (await ctx.session.execute(select(exists().where(Order.delivery_zone_id == zone_id)))).scalar()
        if used:
            zone.is_active = False
            zone.position = len(data.zones) + 1
            notes.append(f"La zona «{zone.name}» tiene pedidos: quedó pausada en vez de borrarse.")
        else:
            await ctx.session.delete(zone)

    # Horario: se reemplaza completo.
    await ctx.session.execute(delete(BusinessHours).where(BusinessHours.tenant_id == ctx.tenant_id))
    for h in data.hours:
        ctx.add(BusinessHours(weekday=h.weekday, opens_at=h.opens_at, closes_at=h.closes_at))

    _audit(ctx, "store.delivery_updated", {"zones": len(data.zones), "hours": len(data.hours)})
    await ctx.session.commit()
    return await _delivery(ctx, notes)
