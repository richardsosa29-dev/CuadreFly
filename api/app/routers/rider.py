"""Modo motorizado.

Se entra de dos formas:
- con la sesión de alguien del equipo con puesto `rider`: ve los pedidos que le asignaron, de todas las
  tiendas donde trabaja;
- con el enlace de un solo pedido (cabecera X-Driver-Token), para quien no tiene cuenta.

Es lo único que un motorizado puede abrir: el panel rechaza su puesto (tenancy.py). Aquí no sale nada
del comercio que no haga falta para entregar.
"""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, time
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from pydantic import AwareDatetime, BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import settlement, tracking
from ..config import settings
from ..db import get_session
from ..hours import TZ, format_when
from ..models import AuditEvent, DeliveryZone, Membership, Order, RiderPayout, RiderProfile, Tenant, User
from ..money import usd_to_bs_cents
from ..orders import CASH_METHODS, PAYMENT_LABELS, format_phone, map_link
from ..plans import require
from ..ratelimit import clear, count
from ..rates import current_rate
from ..routing import route
from ..security import current_user
from ..tenancy import CASHIERS, RIDER, PanelTenant, TenantContext

router = APIRouter(tags=["motorizado"])

_BAD_LINK = HTTPException(status.HTTP_401_UNAUTHORIZED, "Este enlace ya no sirve. Pide uno nuevo al restaurante.")
_NOT_YOURS = HTTPException(status.HTTP_404_NOT_FOUND, "Este pedido no está asignado a ti.")
_CLOSED = HTTPException(status.HTTP_410_GONE, "Este pedido ya se cerró. Gracias por la entrega.")
NEEDS_PLAN = "El modo motorizado viene con el plan Crece."
PIN_TRIES = 5

Session = Annotated[AsyncSession, Depends(get_session)]


# --- Quién entra ----------------------------------------------------------------------


@dataclass
class Rider:
    """Una sesión del equipo (`user`) o el enlace de un pedido (`order_id` y su versión)."""

    user: User | None = None
    order_id: uuid.UUID | None = None
    link_version: int | None = None


async def rider(
    request: Request, session: Session, x_driver_token: Annotated[str, Header(max_length=1000)] = ""
) -> Rider:
    if not x_driver_token:
        return Rider(user=await current_user(request, session))
    found = tracking.read_driver_token(x_driver_token)
    if found is None:
        raise _BAD_LINK
    return Rider(order_id=found[0], link_version=found[1])


CurrentRider = Annotated[Rider, Depends(rider)]


def _assigned(user: User):  # noqa: ANN202
    """Pedidos asignados a esta persona, solo donde hoy sigue siendo motorizado y la tienda no está suspendida."""
    return (
        select(Order, Tenant)
        .join(Tenant, Tenant.id == Order.tenant_id)
        .join(Membership, (Membership.tenant_id == Order.tenant_id) & (Membership.user_id == Order.rider_user_id))
        .where(Order.rider_user_id == user.id, Membership.role == RIDER, Tenant.status != "suspended")
    )


async def _find(session: AsyncSession, who: Rider, order_id: uuid.UUID) -> tuple[Order, Tenant]:
    """El pedido, si le toca a quien pregunta y sigue abierto."""
    if who.user is not None:
        row = (await session.execute(_assigned(who.user).where(Order.id == order_id))).one_or_none()
        if row is None:
            raise _NOT_YOURS
        order, tenant = row
    else:
        if who.order_id != order_id:
            raise _NOT_YOURS
        order = await session.get(Order, order_id)
        tenant = await session.get(Tenant, order.tenant_id) if order else None
        # Un pedido cerrado se explica como tal; un enlace anulado, como enlace que no sirve.
        if order is None or tenant is None or (
            order.status not in tracking.CLOSED and order.rider_link_version != who.link_version
        ):
            raise _BAD_LINK
        if tenant.status == "suspended":
            raise _CLOSED
    if order.status not in tracking.RIDER_OPEN:
        raise _CLOSED
    return order, tenant


# --- Qué ve ---------------------------------------------------------------------------


class Charge(BaseModel):
    """paid: el banco ya lo confirmó · collect: se cobra en la puerta · ask: nadie lo ha verificado."""

    kind: Literal["paid", "collect", "ask"]
    label: str
    total_usd_cents: int
    total_bs_cents: int
    # Con cuánto dijo que paga (en la moneda del método) y el vuelto.
    tendered_cents: int | None = None
    currency: Literal["usd", "bs"] | None = None
    change_usd_cents: int | None = None
    change_bs_cents: int | None = None


class RiderOrder(BaseModel):
    id: uuid.UUID
    number: int
    status: str
    stage: str | None
    ready: bool  # la cocina ya lo entregó: se puede salir
    when_label: str
    store_name: str
    store_phone: str | None
    store_address: str | None
    customer_name: str
    customer_phone: str
    customer_whatsapp: str
    zone_name: str | None
    address: str | None
    notes: str | None
    items: list[str]
    map_url: str | None
    map: tracking.OrderMap | None
    to_store: dict | None  # ruta hasta el local, antes de recoger
    charge: Charge
    needs_pin: bool


class ActiveOut(BaseModel):
    rider_name: str | None  # None: entró con el enlace de un pedido
    orders: list[RiderOrder]


def charge(order: Order) -> Charge:
    c = Charge(
        kind="collect",
        label=PAYMENT_LABELS.get(order.payment_method, order.payment_method),
        total_usd_cents=order.total_usd_cents,
        total_bs_cents=order.total_bs_cents,
    )
    if order.paid_at is not None:
        c.kind = "paid"
    elif order.payment_method not in (*CASH_METHODS, "punto"):
        c.kind = "ask"  # Zelle o Pago Móvil por WhatsApp: puede que haya llegado, puede que no
    elif order.cash_tendered_cents is not None:
        c.tendered_cents = order.cash_tendered_cents
        if order.payment_method == "efectivo_usd":
            c.currency = "usd"
            c.change_usd_cents = order.cash_tendered_cents - order.total_usd_cents
            c.change_bs_cents = usd_to_bs_cents(c.change_usd_cents, order.rate)
        else:
            c.currency = "bs"
            c.change_bs_cents = order.cash_tendered_cents - order.total_bs_cents
    return c


async def _out(session: AsyncSession, order: Order, tenant: Tenant) -> RiderOrder:
    zone = await session.get(DeliveryZone, order.delivery_zone_id) if order.delivery_zone_id else None
    view = tracking.order_map(order, staff=True)
    to_store = None
    if view and view.driver and order.status != "on_the_way":
        # Redondeado a unos 100 m: mientras espera en el mismo sitio no se vuelve a consultar la ruta.
        r = await route(round(view.driver.lat, 3), round(view.driver.lng, 3), view.store.lat, view.store.lng)
        to_store = {"geometry": r.geometry, "distance_km": r.distance_km, "duration_min": r.duration_min}
    return RiderOrder(
        id=order.id,
        number=order.number,
        status=order.status,
        stage=order.delivery_stage,
        ready=order.status in ("ready", "on_the_way"),
        when_label=format_when(order.scheduled_for) if order.scheduled_for else "Lo antes posible",
        store_name=tenant.name,
        store_phone=tenant.whatsapp,
        store_address=tenant.address,
        customer_name=order.customer_name,
        customer_phone=format_phone(order.customer_phone),
        customer_whatsapp=order.customer_phone,
        zone_name=zone.name if zone else None,
        address=order.address,
        notes=order.notes,
        items=[f"{i.quantity} × {i.name}" for i in order.items],
        map_url=map_link(order),
        map=view,
        to_store=to_store,
        charge=charge(order),
        needs_pin=order.delivery_pin is not None,
    )


@router.get("/api/rider/active", response_model=ActiveOut)
async def active(who: CurrentRider, session: Session) -> ActiveOut:
    if who.user is None:
        assert who.order_id is not None
        return ActiveOut(rider_name=None, orders=[await _out(session, *await _find(session, who, who.order_id))])
    stmt = _assigned(who.user).where(Order.status.in_(tracking.RIDER_OPEN)).order_by(Order.created_at).limit(30)
    rows = (await session.execute(stmt)).all()
    return ActiveOut(rider_name=who.user.full_name, orders=[await _out(session, o, t) for o, t in rows])


# --- Mis ganancias ----------------------------------------------------------------------


class MyRide(BaseModel):
    number: int
    delivered_at: datetime
    earned_usd_cents: int
    cash_cents: int  # lo que cobró en la puerta, en su moneda
    cash_currency: str | None


class MyPayout(BaseModel):
    status: str
    amount_usd_cents: int
    amount_ves_cents: int | None
    reference: str | None
    at: datetime | None


class MyStore(BaseModel):
    store_name: str
    rides: list[MyRide]
    earned_usd_cents: int
    # De siempre, no solo de hoy
    cash_usd_cents: int
    cash_bs_cents: int
    net_usd_cents: int
    net_bs_cents: int | None
    payouts: list[MyPayout]


@router.get("/api/rider/earnings", response_model=list[MyStore])
async def earnings(who: CurrentRider, session: Session) -> list[MyStore]:
    """Lo de hoy y el saldo, por tienda. Solo con cuenta: un enlace es de un pedido, no de una persona."""
    if who.user is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Entra con tu cuenta para ver tus ganancias.")
    today = datetime.now(TZ).date()
    start = datetime.combine(today, time.min, TZ)
    try:
        rate = (await current_rate(session, today)).rate
    except HTTPException:
        rate = None
    stores = await session.execute(
        select(RiderProfile, Tenant)
        .join(Tenant, Tenant.id == RiderProfile.tenant_id)
        .join(Membership, (Membership.tenant_id == Tenant.id) & (Membership.user_id == RiderProfile.user_id))
        .where(RiderProfile.user_id == who.user.id, Membership.role == RIDER, Tenant.status != "suspended")
        .order_by(Tenant.name)
    )
    out = []
    for profile, tenant in stores.all():
        mine = (await settlement.balances(session, tenant.id, profile.id)).get(profile.id, settlement.Balance())
        orders = (
            await session.execute(
                select(Order)
                .where(
                    Order.rider_id == profile.id,
                    Order.delivered_at >= start,
                    Order.rider_net_earning_usd_cents.is_not(None),
                )
                .order_by(Order.delivered_at.desc())
            )
        ).scalars().all()
        paid = await session.execute(
            select(RiderPayout)
            .where(RiderPayout.rider_id == profile.id, RiderPayout.status != "draft")
            .order_by(RiderPayout.created_at.desc())
            .limit(10)
        )
        rides = []
        for o in orders:
            cash = o.payment_method in CASH_METHODS and o.paid_at is None
            in_usd = o.payment_method == "efectivo_usd"
            rides.append(
                MyRide(
                    number=o.number,
                    delivered_at=o.delivered_at,
                    earned_usd_cents=o.rider_net_earning_usd_cents,
                    cash_cents=(o.total_usd_cents if in_usd else o.total_bs_cents) if cash else 0,
                    cash_currency=("usd" if in_usd else "bs") if cash else None,
                )
            )
        out.append(
            MyStore(
                store_name=tenant.name,
                rides=rides,
                earned_usd_cents=sum(r.earned_usd_cents for r in rides),
                cash_usd_cents=mine.cash["usd"].cents,
                cash_bs_cents=mine.cash["bs"].cents,
                net_usd_cents=mine.net_usd_cents,
                net_bs_cents=settlement.in_bs(mine.net_usd_cents, rate) if rate else None,
                payouts=[
                    MyPayout(
                        status=p.status,
                        amount_usd_cents=p.amount_usd_cents,
                        amount_ves_cents=p.amount_ves_cents,
                        reference=p.r4_reference,
                        at=p.closed_at or p.sent_at,
                    )
                    for p in paid.scalars()
                ],
            )
        )
    return out


# --- GPS ------------------------------------------------------------------------------


class Pulse(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    heading: float | None = Field(default=None, ge=0, le=360)
    speed: float | None = Field(default=None, ge=0, le=200)  # m/s
    accuracy: float | None = Field(default=None, ge=0, le=100_000)  # m
    battery_level: int | None = Field(default=None, ge=0, le=100)
    recorded_at: AwareDatetime


class TelemetryIn(BaseModel):
    # Uno en vivo, o varios guardados mientras no había señal.
    points: list[Pulse] = Field(min_length=1, max_length=60)
    # Hora del teléfono al enviar: si su reloj está adelantado o atrasado, se corrige.
    sent_at: AwareDatetime


class TelemetryOut(BaseModel):
    accepted: int
    rejected: int


@router.post("/api/rider/orders/{order_id}/telemetry", response_model=TelemetryOut)
async def telemetry(order_id: uuid.UUID, data: TelemetryIn, who: CurrentRider, session: Session) -> TelemetryOut:
    order, _ = await _find(session, who, order_id)
    if await count(f"driver:{order.id}", 60) > 60:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Demasiadas posiciones seguidas.")
    await session.refresh(order, with_for_update=True)
    if order.status not in tracking.RIDER_OPEN:
        raise _CLOSED  # lo acaban de cerrar: su posición no se vuelve a guardar
    now = datetime.now(UTC)
    drift = now - data.sent_at
    accepted: Pulse | None = None
    n = 0
    for p in sorted(data.points, key=lambda p: p.recorded_at):
        at = min(p.recorded_at + drift, now)
        if tracking.plausible(order, p.lat, p.lng, p.accuracy, at, now):
            tracking.place_driver(order, p.lat, p.lng, p.heading, at)
            accepted = p
            n += 1
    moved = [order]
    if accepted is not None:
        if who.user is not None:
            # Lleva varios pedidos a la vez: quien ya lo espera en camino ve la misma moto.
            others = _assigned(who.user).where(Order.status == "on_the_way", Order.id != order.id)
            for other, _tenant in (await session.execute(others)).all():
                tracking.place_driver(other, accepted.lat, accepted.lng, accepted.heading, order.driver_updated_at)
                moved.append(other)
        await session.commit()
        key = str(who.user.id) if who.user else f"o:{order.id}"
        await tracking.report_rider(order.tenant_id, key, accepted.lat, accepted.lng)
        for o in moved:
            await tracking.announce_driver(o, accepted.battery_level)
    return TelemetryOut(accepted=n, rejected=len(data.points) - n)


# --- Etapas ---------------------------------------------------------------------------


class StageIn(BaseModel):
    status: Literal["at_store", "picked_up", "on_the_way", "arriving", "delivered"]
    pin: str | None = Field(default=None, max_length=8)
    note: str | None = Field(default=None, max_length=300)


class StageOut(BaseModel):
    status: str
    stage: str | None


async def _check_pin(order: Order, pin: str | None) -> None:
    if order.delivery_pin is None:
        return
    if not (pin or "").strip():
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Pide al cliente su código de 4 dígitos.")
    # Se cuenta antes de comparar: varios intentos a la vez no se saltan el límite.
    if await count(f"pin:{order.id}", 12 * 3600) > PIN_TRIES:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Demasiados intentos. Llama al restaurante para que cierre el pedido."
        )
    if (pin or "").strip() != order.delivery_pin:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Ese código no es. Revísalo con el cliente.")
    await clear(f"pin:{order.id}")


@router.post("/api/rider/orders/{order_id}/status", response_model=StageOut)
async def set_stage(order_id: uuid.UUID, data: StageIn, who: CurrentRider, session: Session) -> StageOut:
    order, _ = await _find(session, who, order_id)
    await session.refresh(order, with_for_update=True)  # la caja puede estar cambiándolo a la vez
    if order.status not in tracking.RIDER_OPEN:
        raise _CLOSED
    if data.status == order.delivery_stage:  # reenvío tras perder la señal
        return StageOut(status=order.status, stage=order.delivery_stage)
    if data.status not in tracking.NEXT_STAGE.get(order.delivery_stage, ()):
        raise HTTPException(status.HTTP_409_CONFLICT, "Ese paso no corresponde ahora. Actualiza la página.")
    if data.status in ("picked_up", "on_the_way") and order.status != "ready":
        raise HTTPException(status.HTTP_409_CONFLICT, "El restaurante todavía no marca el pedido como listo.")

    if data.status == "delivered":
        await _check_pin(order, data.pin)
        order.delivery_note = (data.note or "").strip() or None
    if data.status in ("on_the_way", "delivered"):
        tracking.set_status(order, data.status)
        await settlement.record_delivery(session, order)
    else:
        order.delivery_stage = data.status
    session.add(
        AuditEvent(
            tenant_id=order.tenant_id,
            actor_user_id=who.user.id if who.user else None,
            action=f"delivery.{data.status}",
            data={"order_id": str(order.id), "number": order.number, "via": "equipo" if who.user else "enlace"},
        )
    )
    await session.commit()
    await tracking.announce(order)
    return StageOut(status=order.status, stage=order.delivery_stage)


# --- Despacho desde el panel ------------------------------------------------------------


class RiderOption(BaseModel):
    rider_id: uuid.UUID
    user_id: uuid.UUID | None  # None: frecuente sin cuenta, recibe el pedido por enlace
    name: str
    open_orders: int


class AssignIn(BaseModel):
    """Alguien del equipo (`user_id`), una ficha sin cuenta (`rider_id`) o nadie."""

    user_id: uuid.UUID | None = None
    rider_id: uuid.UUID | None = None


class RiderLink(BaseModel):
    path: str
    map: tracking.OrderMap | None
    # En la laptop el panel ofrece simular el recorrido.
    simulator: bool


async def _dispatchable(ctx: TenantContext, order_id: uuid.UUID) -> Order:
    ctx.require_role(CASHIERS, "El motorizado lo asignan el dueño, el gerente o la caja.")
    require(ctx.tenant, "gps", NEEDS_PLAN)
    order = await ctx.get_or_404(Order, order_id, "Ese pedido no existe.")
    await ctx.session.refresh(order, with_for_update=True)  # que no lo entreguen mientras cambia de manos
    if order.fulfillment != "delivery" or order.status not in tracking.RIDER_OPEN:
        raise HTTPException(status.HTTP_409_CONFLICT, "Este pedido no tiene un delivery abierto.")
    return order


@router.get("/api/panel/{slug}/riders", response_model=list[RiderOption])
async def riders(ctx: PanelTenant) -> list[RiderOption]:
    ctx.require_role(CASHIERS, "El motorizado lo asignan el dueño, el gerente o la caja.")
    team = (
        select(Membership.user_id)
        .join(User, User.id == Membership.user_id)
        .where(Membership.tenant_id == ctx.tenant_id, Membership.role == RIDER, User.is_active)
    )
    people = await ctx.session.execute(
        ctx.select(RiderProfile)
        .where(RiderProfile.is_active, RiderProfile.user_id.is_(None) | RiderProfile.user_id.in_(team))
        .order_by(RiderProfile.user_id.is_(None), RiderProfile.name)
    )
    taken = (
        await ctx.session.execute(
            select(Order.rider_id).where(
                Order.tenant_id == ctx.tenant_id,
                Order.rider_id.is_not(None),
                Order.status.in_(tracking.RIDER_OPEN),
            )
        )
    ).scalars().all()
    return [
        RiderOption(rider_id=r.id, user_id=r.user_id, name=r.name, open_orders=taken.count(r.id)) for r in people.scalars()
    ]


@router.post("/api/panel/{slug}/orders/{order_id}/rider", status_code=status.HTTP_204_NO_CONTENT)
async def assign(ctx: PanelTenant, order_id: uuid.UUID, data: AssignIn) -> None:
    order = await _dispatchable(ctx, order_id)
    user_id, profile = data.user_id, None
    if data.rider_id is not None:
        profile = await ctx.get_or_404(RiderProfile, data.rider_id, "Ese motorizado no existe.")
        if not profile.is_active:
            raise HTTPException(status.HTTP_409_CONFLICT, "Ese motorizado está desactivado.")
        user_id = profile.user_id
    if user_id is not None:
        member = await ctx.session.execute(
            select(User)
            .join(Membership, Membership.user_id == User.id)
            .where(Membership.tenant_id == ctx.tenant_id, Membership.user_id == user_id, Membership.role == RIDER)
        )
        user = member.unique().scalar_one_or_none()
        if user is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Esa persona no es motorizado de esta tienda.")
        profile = await settlement.ensure_rider(ctx.session, ctx.tenant_id, user)
    rider_id = profile.id if profile else None
    if user_id == order.rider_user_id and rider_id == order.rider_id:
        return
    order.rider_user_id = user_id
    order.rider_id = rider_id
    # Cambió de manos: los enlaces enviados antes dejan de servir y su última posición ya no vale.
    order.driver_lat = order.driver_lng = order.driver_heading = order.driver_updated_at = None
    await tracking.drop_links(ctx.session, order)
    _audit(ctx, order, "order.rider_assigned", rider=str(rider_id) if rider_id else None)
    await ctx.session.commit()
    await tracking.announce(order)


@router.post("/api/panel/{slug}/orders/{order_id}/driver-link", response_model=RiderLink)
async def driver_link(ctx: PanelTenant, order_id: uuid.UUID) -> RiderLink:
    """Enlace para un motorizado sin cuenta. Va detrás de «#»: así no queda en los registros de los servidores."""
    order = await _dispatchable(ctx, order_id)
    return _link(order)


@router.delete("/api/panel/{slug}/orders/{order_id}/driver-link", response_model=RiderLink)
async def revoke_link(ctx: PanelTenant, order_id: uuid.UUID) -> RiderLink:
    """Anula los enlaces enviados y devuelve uno nuevo."""
    order = await _dispatchable(ctx, order_id)
    await tracking.drop_links(ctx.session, order)
    _audit(ctx, order, "order.rider_link_revoked")
    await ctx.session.commit()
    return _link(order)


def _link(order: Order) -> RiderLink:
    return RiderLink(
        path=f"/moto#{tracking.driver_token(order)}",
        map=tracking.order_map(order, staff=True),
        simulator=settings.is_dev and settings.r4_mode == "simulator",
    )


def _audit(ctx: TenantContext, order: Order, action: str, **data: str | None) -> None:
    ctx.session.add(
        AuditEvent(
            tenant_id=ctx.tenant_id,
            actor_user_id=ctx.user_id,
            action=action,
            data={"order_id": str(order.id), "number": order.number, **data},
        )
    )
