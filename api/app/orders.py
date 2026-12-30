"""Pedidos: cotización (precio real calculado en el servidor), creación y mensaje de WhatsApp.

El cliente nunca manda precios: manda productos, opciones y cantidades, y aquí se calcula todo
con el menú y la tasa vigentes. La misma función sirve para mostrar el total y para crear el pedido.
"""

import secrets
import uuid
from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select, update

from . import delivery_pricing
from .config import settings
from .delivery_pricing import DeliveryQuote, Point
from .hours import TZ, format_when, schedule_slots, store_status
from .models import BusinessHours, Coupon, Customer, DeliveryPricing, DeliveryZone, Order, OrderItem, Product, Tenant
from .money import usd_to_bs_cents
from .plans import has, usable_zones
from .rates import current_rate
from .tenancy import TenantContext

PaymentMethod = Literal["pago_movil", "efectivo_usd", "efectivo_bs", "zelle", "punto"]

PAYMENT_LABELS: dict[str, str] = {
    "pago_movil": "Pago Móvil",
    "efectivo_usd": "Efectivo en $",
    "efectivo_bs": "Efectivo en Bs",
    "zelle": "Zelle",
    "punto": "Punto de venta en la entrega",
}


# En estos el cliente puede decir con cuánto paga, para que el motorizado lleve el vuelto.
CASH_METHODS = ("efectivo_usd", "efectivo_bs")


# --- Entrada ----------------------------------------------------------------------


class ItemIn(BaseModel):
    product_id: uuid.UUID
    quantity: int = Field(ge=1, le=50)
    option_ids: list[uuid.UUID] = Field(default_factory=list, max_length=30)
    note: str | None = Field(default=None, max_length=300)


class OrderDraft(BaseModel):
    fulfillment: Literal["delivery", "pickup"]
    zone_id: uuid.UUID | None = None
    # Delivery por GPS: el pin del cliente. Tiene prioridad sobre la zona.
    dropoff: Point | None = None
    address: str | None = Field(default=None, max_length=300)
    scheduled_for: datetime | None = None
    coupon_code: str | None = Field(default=None, max_length=40)
    items: list[ItemIn] = Field(min_length=1, max_length=50)


class CustomerIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    phone: str = Field(max_length=20)
    cedula: str | None = Field(default=None, max_length=15)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        return " ".join(v.split())

    @field_validator("phone")
    @classmethod
    def _phone(cls, v: str) -> str:
        phone = normalize_phone(v)
        if phone is None:
            raise ValueError("Escribe un teléfono venezolano, por ejemplo 0412-555-1234")
        return phone

    @field_validator("cedula")
    @classmethod
    def _cedula(cls, v: str | None) -> str | None:
        if v is None or not v.strip():
            return None
        ced = normalize_cedula(v)
        if ced is None:
            raise ValueError("Escribe la cédula así: V-12345678")
        return ced


class OrderCreate(OrderDraft):
    customer: CustomerIn
    payment_method: PaymentMethod
    notes: str | None = Field(default=None, max_length=300)
    # Con cuánto paga: en $ si es efectivo_usd, en Bs si es efectivo_bs. En los demás métodos se ignora.
    cash_tendered_cents: int | None = Field(default=None, gt=0, le=1_000_000_000)
    # pasarela: Pago Móvil conciliado con R4 · whatsapp: el pedido sale por chat y el pago se coordina ahí
    send_via: Literal["pasarela", "whatsapp"] = "whatsapp"
    # Precio del delivery que vio el cliente, firmado por /quote. Obligatorio si hay pin.
    delivery_token: str | None = Field(default=None, max_length=2000)


def normalize_phone(raw: str) -> str | None:
    """Devuelve 58 + 10 dígitos (584121234567) o None."""
    digits = "".join(ch for ch in raw if ch.isdigit())
    if digits.startswith("58") and len(digits) == 12:
        digits = digits[2:]
    elif digits.startswith("0") and len(digits) == 11:
        digits = digits[1:]
    if len(digits) != 10 or not digits.startswith(("412", "414", "416", "424", "426", "422", "2")):
        return None
    return "58" + digits


def normalize_cedula(raw: str) -> str | None:
    """'v 18.456.221' -> 'V18456221'. Así se compara con lo que reporta el banco."""
    s = raw.strip().upper().replace(".", "").replace("-", "").replace(" ", "")
    letter = s[0] if s and s[0] in "VEJPG" else "V"
    digits = s[1:] if s and s[0].isalpha() else s
    if not digits.isdigit() or not 5 <= len(digits) <= 9:
        return None
    return f"{letter}{int(digits)}"


def format_phone(phone: str) -> str:
    """584121234567 -> 0412-123-4567."""
    local = "0" + phone[2:]
    return f"{local[:4]}-{local[4:7]}-{local[7:]}"


# --- Cotización -------------------------------------------------------------------


@dataclass
class Problem:
    code: str
    message: str
    product_id: uuid.UUID | None = None


@dataclass
class QuoteLine:
    product_id: uuid.UUID
    name: str
    quantity: int
    unit_price_usd_cents: int
    options: list[dict]
    note: str | None
    line_total_usd_cents: int


@dataclass
class Quote:
    lines: list[QuoteLine] = field(default_factory=list)
    subtotal_usd_cents: int = 0
    discount_usd_cents: int = 0
    coupon_code: str | None = None
    coupon_free_delivery: bool = False
    delivery_fee_usd_cents: int = 0
    rider_gross_fee_usd_cents: int | None = None  # la carrera sin promociones
    zone: DeliveryZone | None = None
    delivery: DeliveryQuote | None = None
    total_usd_cents: int = 0
    total_bs_cents: int = 0
    rate: Decimal = Decimal(0)
    rate_day: str = ""
    scheduled_for: datetime | None = None
    problems: list[Problem] = field(default_factory=list)


def _rate(rate: Decimal) -> str:
    whole, dec = f"{rate:.2f}".split(".")
    return f"{int(whole):,}".replace(",", ".") + "," + dec


def _usd(cents: int) -> str:
    sign = "-" if cents < 0 else ""
    cents = abs(cents)
    whole = f"{cents // 100:,}".replace(",", ".")
    return f"{sign}${whole},{cents % 100:02d}"


def _bs(cents: int) -> str:
    whole = f"{cents // 100:,}".replace(",", ".")
    return f"Bs. {whole},{cents % 100:02d}"


async def quote(ctx: TenantContext, draft: OrderDraft, now: datetime | None = None) -> Quote:
    s = ctx.session
    t = ctx.tenant
    now = (now or datetime.now(TZ)).astimezone(TZ)
    rate = await current_rate(s, now.date())
    q = Quote(rate=rate.rate, rate_day=rate.day.isoformat())

    # Productos del comercio (los de otro comercio simplemente no aparecen).
    ids = {i.product_id for i in draft.items}
    products = {p.id: p for p in (await s.execute(ctx.select(Product).where(Product.id.in_(ids)))).scalars()}

    for item in draft.items:
        p = products.get(item.product_id)
        if p is None:
            q.problems.append(Problem("product_missing", "Un plato de tu carrito ya no está en el menú. Lo quitamos.", item.product_id))
            continue
        if not p.is_available:
            q.problems.append(Problem("product_unavailable", f"Se agotó {p.name}, lo quitamos de tu carrito.", p.id))
            continue

        chosen = set(item.option_ids)
        unit = p.price_usd_cents
        opts: list[dict] = []
        known: set[uuid.UUID] = set()
        line_ok = True
        for g in p.option_groups:
            picked = [o for o in g.options if o.id in chosen]
            known.update(o.id for o in g.options)
            if any(not o.is_available for o in picked):
                q.problems.append(Problem("option_unavailable", f"Una opción de {p.name} se agotó. Elige otra.", p.id))
                line_ok = False
            if len(picked) < g.min_select or len(picked) > g.max_select:
                q.problems.append(Problem("options_invalid", f"Revisa «{g.name}» en {p.name}.", p.id))
                line_ok = False
            for o in picked:
                unit += o.price_delta_usd_cents
                opts.append({"group": g.name, "name": o.name, "price_delta_usd_cents": o.price_delta_usd_cents})
        if chosen - known:
            q.problems.append(Problem("options_invalid", f"Revisa las opciones de {p.name}.", p.id))
            line_ok = False
        if not line_ok:
            continue

        note = (item.note or "").strip() or None
        q.lines.append(QuoteLine(p.id, p.name, item.quantity, unit, opts, note, unit * item.quantity))

    q.subtotal_usd_cents = sum(line.line_total_usd_cents for line in q.lines)

    # Cupón
    if draft.coupon_code and draft.coupon_code.strip():
        code = draft.coupon_code.strip().upper()
        coupon = (await s.execute(ctx.select(Coupon).where(Coupon.code == code, Coupon.is_active))).scalar_one_or_none()
        if coupon is None or (coupon.max_uses is not None and coupon.uses >= coupon.max_uses):
            q.problems.append(Problem("coupon_invalid", "Ese cupón no existe o ya venció."))
        elif q.subtotal_usd_cents < coupon.min_order_usd_cents:
            q.problems.append(
                Problem("coupon_invalid", f"Ese cupón aplica desde {_usd(coupon.min_order_usd_cents)}.")
            )
        else:
            q.coupon_code = coupon.code
            if coupon.kind == "percent":
                q.discount_usd_cents = q.subtotal_usd_cents * coupon.value // 100
            elif coupon.kind == "fixed":
                q.discount_usd_cents = min(coupon.value, q.subtotal_usd_cents)
            elif coupon.kind == "free_delivery":
                q.coupon_free_delivery = True

    if q.subtotal_usd_cents and q.subtotal_usd_cents < t.min_order_usd_cents:
        q.problems.append(Problem("below_minimum", f"El pedido mínimo es {_usd(t.min_order_usd_cents)}."))

    # Entrega
    if draft.fulfillment == "delivery":
        if not t.delivery_enabled:
            q.problems.append(Problem("fulfillment_unavailable", "Esta tienda no hace delivery. Cambia a pick-up."))
        elif draft.dropoff is not None and (pricing := await delivery_pricing.active(ctx)) is not None:
            await _quote_by_route(ctx, pricing, draft, q, now)
        elif draft.zone_id is None:
            q.problems.append(Problem("zone_required", "Dinos a dónde llevamos el pedido para calcular el delivery."))
        else:
            zone = next((z for z in await usable_zones(ctx) if z.id == draft.zone_id), None)
            if zone is None:
                q.problems.append(Problem("zone_invalid", "Aún no llegamos a esa zona. Puedes cambiar a pick-up."))
            else:
                q.zone = zone
                q.rider_gross_fee_usd_cents = zone.fee_usd_cents
                q.delivery_fee_usd_cents = _charged_fee(t, q, zone.fee_usd_cents)
    elif not t.pickup_enabled:
        q.problems.append(Problem("fulfillment_unavailable", "Esta tienda solo hace delivery."))

    # Hora
    hours = list((await s.execute(ctx.select(BusinessHours))).scalars())
    if draft.scheduled_for is None:
        if not store_status(t, hours, now).is_open:
            q.problems.append(Problem("closed", "Estamos cerrados. Programa tu pedido para cuando abramos."))
    else:
        wanted = draft.scheduled_for.astimezone(TZ)
        slots = schedule_slots(t, hours, now)
        if not t.scheduling_enabled or wanted not in slots:
            q.problems.append(Problem("slot_invalid", "Esa hora ya no está disponible. Elige otra franja."))
        elif await _slot_taken(ctx, wanted) >= t.slot_capacity:
            q.problems.append(Problem("slot_full", "Esa hora ya está llena. Elige la siguiente franja."))
        else:
            q.scheduled_for = wanted

    q.total_usd_cents = q.subtotal_usd_cents - q.discount_usd_cents + q.delivery_fee_usd_cents
    q.total_bs_cents = usd_to_bs_cents(q.total_usd_cents, q.rate)
    if isinstance(draft, OrderCreate) and draft.cash_tendered_cents and draft.payment_method in CASH_METHODS:
        total = q.total_usd_cents if draft.payment_method == "efectivo_usd" else q.total_bs_cents
        if draft.cash_tendered_cents < total:
            q.problems.append(Problem("cash_short", "Con ese monto no alcanza. Escribe con cuánto vas a pagar."))
    return q


def _charged_fee(t: Tenant, q: Quote, fee_usd_cents: int) -> int:
    """La tarifa, o cero si el pedido se ganó el delivery gratis (por monto o por cupón)."""
    free_from = t.free_delivery_from_usd_cents
    free_by_amount = free_from is not None and q.subtotal_usd_cents - q.discount_usd_cents >= free_from
    return 0 if (free_by_amount or q.coupon_free_delivery) else fee_usd_cents


async def _quote_by_route(ctx: TenantContext, cfg: DeliveryPricing, draft: OrderDraft, q: Quote, now: datetime) -> None:
    assert draft.dropoff is not None
    d = await delivery_pricing.calculate(ctx, cfg, draft.dropoff, draft.scheduled_for, now)
    if isinstance(draft, OrderCreate):
        # Al crear se cobra lo que se cotizó, no lo que daría ahora: la demanda pudo cambiar.
        signed = delivery_pricing.verify(draft.delivery_token or "", ctx.tenant_id, draft.dropoff, draft.scheduled_for)
        if signed is None:
            q.problems.append(
                Problem("delivery_quote_expired", "Actualizamos el precio del delivery. Revísalo y envía de nuevo.")
            )
            return
        d.breakdown = signed.breakdown
        if d.route is not None:
            d.route.distance_km, d.route.duration_min = signed.distance_km, signed.duration_min
    if not d.covered:
        q.problems.append(Problem("out_of_coverage", d.problem or delivery_pricing.NO_COVERAGE))
        return
    q.delivery = d
    q.rider_gross_fee_usd_cents = d.breakdown.gross_usd_cents
    q.delivery_fee_usd_cents = _charged_fee(ctx.tenant, q, d.breakdown.fee_usd_cents)


async def _slot_taken(ctx: TenantContext, start: datetime) -> int:
    stmt = (
        select(func.count())
        .select_from(Order)
        .where(Order.tenant_id == ctx.tenant_id, Order.scheduled_for == start, Order.status != "cancelled")
    )
    return (await ctx.session.execute(stmt)).scalar_one()


async def slot_availability(ctx: TenantContext, now: datetime | None = None) -> list[tuple[datetime, bool]]:
    hours = list((await ctx.session.execute(ctx.select(BusinessHours))).scalars())
    slots = schedule_slots(ctx.tenant, hours, now)
    if not slots:
        return []
    rows = await ctx.session.execute(
        select(Order.scheduled_for, func.count())
        .where(
            Order.tenant_id == ctx.tenant_id,
            Order.scheduled_for.in_(slots),
            Order.status != "cancelled",
        )
        .group_by(Order.scheduled_for)
    )
    taken = {dt.astimezone(TZ): n for dt, n in rows}
    return [(s, taken.get(s, 0) < ctx.tenant.slot_capacity) for s in slots]


# --- Creación ---------------------------------------------------------------------


async def create_order(ctx: TenantContext, data: OrderCreate, q: Quote, channel: str) -> Order:
    s = ctx.session
    t = ctx.tenant

    # Número correlativo por comercio, sin choques entre pedidos simultáneos.
    number = (
        await s.execute(
            update(Tenant)
            .where(Tenant.id == t.id)
            .values(next_order_number=Tenant.next_order_number + 1)
            .returning(Tenant.next_order_number)
        )
    ).scalar_one() - 1

    customer = (
        await s.execute(ctx.select(Customer).where(Customer.phone == data.customer.phone))
    ).scalar_one_or_none()
    if customer is None:
        customer = Customer(name=data.customer.name, phone=data.customer.phone, addresses=[])
        ctx.add(customer)
    customer.name = data.customer.name
    if data.customer.cedula:
        customer.cedula = data.customer.cedula
    address = (data.address or "").strip() or None
    if data.fulfillment == "delivery" and address and (q.zone or q.delivery):
        saved: dict = {"address": address}
        if q.zone:
            saved["zone_id"] = str(q.zone.id)
        elif data.dropoff:
            saved |= {"lat": data.dropoff.lat, "lng": data.dropoff.lng}
        if saved not in (customer.addresses or []):
            customer.addresses = [saved, *(customer.addresses or [])][:5]
    await s.flush()

    order = Order(
        number=number,
        customer_id=customer.id,
        channel=channel,
        fulfillment=data.fulfillment,
        status="new" if channel in ("whatsapp", "manual") else "pending_payment",
        scheduled_for=q.scheduled_for,
        customer_name=data.customer.name,
        customer_phone=data.customer.phone,
        delivery_zone_id=q.zone.id if q.zone else None,
        address=address if data.fulfillment == "delivery" else None,
        notes=(data.notes or "").strip() or None,
        payment_method=data.payment_method,
        payer_cedula=data.customer.cedula,
        cash_tendered_cents=data.cash_tendered_cents if data.payment_method in CASH_METHODS else None,
        coupon_code=q.coupon_code,
        subtotal_usd_cents=q.subtotal_usd_cents,
        discount_usd_cents=q.discount_usd_cents,
        delivery_fee_usd_cents=q.delivery_fee_usd_cents,
        rider_gross_fee_usd_cents=q.rider_gross_fee_usd_cents,
        total_usd_cents=q.total_usd_cents,
        total_bs_cents=q.total_bs_cents,
        rate=q.rate,
        rate_locked_until=datetime.now(TZ) + timedelta(minutes=settings.rate_lock_minutes),
    )
    order.items = [
        OrderItem(
            tenant_id=t.id,
            product_id=line.product_id,
            name=line.name,
            quantity=line.quantity,
            unit_price_usd_cents=line.unit_price_usd_cents,
            options=line.options,
            note=line.note,
            line_total_usd_cents=line.line_total_usd_cents,
        )
        for line in q.lines
    ]
    if q.delivery and q.delivery.route and data.dropoff:
        d = q.delivery
        order.pickup_lat, order.pickup_lng = d.origin
        order.dropoff_lat, order.dropoff_lng = data.dropoff.lat, data.dropoff.lng
        order.route_polyline = d.route.geometry
        order.distance_km = Decimal(str(d.route.distance_km))
        order.duration_min = d.route.duration_min
        order.h3_origin, order.h3_dest = d.h3_origin, d.h3_dest
        order.pricing_breakdown_json = {**asdict(d.breakdown), "estimated": d.route.estimated}
    # El código se muestra en el seguimiento, así que un pedido tomado por la caja no lo lleva.
    if t.delivery_pin_enabled and has(t, "gps") and data.fulfillment == "delivery" and channel != "manual":
        order.delivery_pin = f"{secrets.randbelow(10_000):04d}"
    ctx.add(order)

    if q.coupon_code:
        await s.execute(
            update(Coupon)
            .where(Coupon.tenant_id == t.id, Coupon.code == q.coupon_code)
            .values(uses=Coupon.uses + 1)
        )
    await s.flush()
    return order


# --- Mensaje de WhatsApp ------------------------------------------------------------


def km_label(km: Decimal | float) -> str:
    return f"{km:.1f}".replace(".", ",") + " km"


def delivery_label(order: Order, zone_name: str | None) -> str | None:
    """A dónde va el pedido en pocas palabras: la zona o, con GPS, la distancia."""
    return zone_name or (km_label(order.distance_km) if order.distance_km is not None else None)


def payment_label(order: Order) -> str:
    """El método y, en efectivo, con cuánto paga y el vuelto."""
    label = PAYMENT_LABELS.get(order.payment_method, order.payment_method)
    if order.cash_tendered_cents is None:
        return label
    money, total = (_usd, order.total_usd_cents) if order.payment_method == "efectivo_usd" else (_bs, order.total_bs_cents)
    change = order.cash_tendered_cents - total
    return f"{label} (paga con {money(order.cash_tendered_cents)}, " + (f"vuelto {money(change)})" if change else "exacto)")


def map_link(order: Order) -> str | None:
    if order.dropoff_lat is None:
        return None
    return f"https://www.google.com/maps/search/?api=1&query={order.dropoff_lat},{order.dropoff_lng}"


def whatsapp_message(tenant: Tenant, order: Order, zone_name: str | None) -> str:
    """Formato acordado en la especificación: pedido, productos, totales, datos y pago."""
    kind = "Delivery" if order.fulfillment == "delivery" else "Pick-up"
    lines = [f"*Pedido #{order.number} · {kind}*", tenant.name, ""]
    for item in order.items:
        lines.append(f"{item.quantity} × {item.name} — {_usd(item.line_total_usd_cents)}")
        if item.options:
            lines.append("   " + ", ".join(o["name"] for o in item.options))
        if item.note:
            lines.append(f"   Nota: {item.note}")
    lines.append("")
    lines.append(f"Subtotal: {_usd(order.subtotal_usd_cents)}")
    if order.coupon_code:
        if order.discount_usd_cents:
            lines.append(f"Cupón {order.coupon_code}: {_usd(-order.discount_usd_cents)}")
        else:
            lines.append(f"Cupón {order.coupon_code}: delivery gratis")
    if order.fulfillment == "delivery":
        fee = _usd(order.delivery_fee_usd_cents) if order.delivery_fee_usd_cents else "gratis"
        lines.append(f"Delivery ({delivery_label(order, zone_name)}): {fee}")
    lines.append(f"*Total: {_usd(order.total_usd_cents)} · {_bs(order.total_bs_cents)}*")
    lines.append(f"Tasa BCV: {_rate(order.rate)}")
    lines.append("")
    lines.append(f"Nombre: {order.customer_name}")
    lines.append(f"Teléfono: {format_phone(order.customer_phone)}")
    if order.fulfillment == "delivery":
        lines.append(f"Ubicación: {map_link(order)}" if order.dropoff_lat is not None else f"Sector: {zone_name}")
        lines.append(f"Dirección: {order.address or '—'}")
    when = format_when(order.scheduled_for) if order.scheduled_for else "Lo antes posible"
    lines.append(f"Entrega: {when}")
    lines.append(f"Pago: {payment_label(order)}")
    if order.notes:
        lines.append(f"Comentario: {order.notes}")
    return "\n".join(lines)
