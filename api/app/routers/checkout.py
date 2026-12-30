"""Compra en la tienda: cotización, franjas, creación del pedido y seguimiento."""

import uuid
from dataclasses import asdict
from datetime import datetime, timedelta
from urllib.parse import quote as urlquote

from fastapi import APIRouter, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import func

from .. import delivery_pricing, events, order_limits, tracking
from ..config import settings
from ..hours import TZ, format_when
from ..models import DeliveryZone, Order, Payment, R4Credentials
from ..money import usd_to_bs_cents
from ..orders import (
    PAYMENT_LABELS,
    OrderCreate,
    OrderDraft,
    Quote,
    create_order,
    delivery_label,
    format_phone,
    normalize_phone,
    quote,
    slot_availability,
    whatsapp_message,
)
from ..r4.reconcile import mark_paid
from ..ratelimit import client_ip, count
from ..plans import has
from ..rates import current_rate
from ..tenancy import PublicTenant

router = APIRouter(prefix="/api/public/stores/{slug}", tags=["compra"])


class ProblemOut(BaseModel):
    code: str
    message: str
    product_id: uuid.UUID | None = None


class LineOut(BaseModel):
    product_id: uuid.UUID | None
    name: str
    quantity: int
    unit_price_usd_cents: int
    options: list[dict]
    note: str | None
    line_total_usd_cents: int


class DeliveryQuoteOut(BaseModel):
    """Delivery por GPS: ruta, precio desglosado y la firma que se manda al crear el pedido."""

    distance_km: float
    duration_min: int
    estimated: bool  # sin proveedor de rutas: distancia aproximada
    route: dict
    h3_dest: str
    fee_usd_cents: int
    fee_bs_cents: int
    breakdown: dict
    token: str
    expires_at: datetime


class QuoteOut(BaseModel):
    lines: list[LineOut]
    subtotal_usd_cents: int
    discount_usd_cents: int
    coupon_code: str | None
    delivery_fee_usd_cents: int
    delivery: DeliveryQuoteOut | None = None
    free_delivery_from_usd_cents: int | None
    total_usd_cents: int
    total_bs_cents: int
    rate: str
    problems: list[ProblemOut]


class SlotOut(BaseModel):
    start: datetime
    label: str
    available: bool


class PaymentInfo(BaseModel):
    """Lo que el cliente necesita para hacer el Pago Móvil y ver si ya entró."""

    status: str  # pending | confirmed
    amount_bs_cents: int
    rate: str
    locked_until: datetime | None
    expired: bool
    bank_label: str
    commerce_phone: str
    rif: str | None
    payer_cedula: str | None
    reference: str | None


class OrderOut(BaseModel):
    id: uuid.UUID
    number: int
    status: str
    channel: str
    fulfillment: str
    created_at: datetime
    scheduled_for: datetime | None
    when_label: str
    lines: list[LineOut]
    subtotal_usd_cents: int
    discount_usd_cents: int
    coupon_code: str | None
    delivery_fee_usd_cents: int
    total_usd_cents: int
    total_bs_cents: int
    rate: str
    zone_name: str | None
    address: str | None
    customer_name: str
    payment_label: str
    whatsapp_url: str | None
    payment: PaymentInfo | None = None
    delivery_stage: str | None = None
    delivery_pin: str | None = None  # el código que el cliente le da al motorizado al recibir
    map: tracking.OrderMap | None = None  # solo con delivery por GPS y mientras está abierto


class ReferenceIn(BaseModel):
    reference: str = Field(min_length=4, max_length=30)
    # Teléfono desde el que se hizo el Pago Móvil: segundo dato que solo conoce quien pagó.
    payer_phone: str = Field(min_length=7, max_length=20)


# Intentos de asociar un pago por referencia, por hora.
REFERENCE_TRIES_PER_ORDER = 5
REFERENCE_TRIES_PER_IP = 30
_NO_MATCH = (
    "No encontramos un Pago Móvil con esa referencia, ese teléfono y el monto de tu pedido. "
    "Revisa los datos tal como aparecen en tu banco o escribe al restaurante."
)


def _delivery_out(ctx: PublicTenant, draft: OrderDraft, q: Quote) -> DeliveryQuoteOut | None:
    d = q.delivery
    if d is None or d.route is None or draft.dropoff is None:
        return None
    token, expires = delivery_pricing.sign(ctx.tenant_id, draft.dropoff, draft.scheduled_for, d)
    return DeliveryQuoteOut(
        distance_km=d.route.distance_km,
        duration_min=d.route.duration_min,
        estimated=d.route.estimated,
        route=d.route.geometry,
        h3_dest=d.h3_dest,
        fee_usd_cents=d.breakdown.fee_usd_cents,
        fee_bs_cents=usd_to_bs_cents(d.breakdown.fee_usd_cents, q.rate),
        breakdown=asdict(d.breakdown),
        token=token,
        expires_at=expires,
    )


def _quote_out(q: Quote, free_from: int | None, delivery: DeliveryQuoteOut | None) -> QuoteOut:
    return QuoteOut(
        delivery=delivery,
        lines=[LineOut(**line.__dict__) for line in q.lines],
        subtotal_usd_cents=q.subtotal_usd_cents,
        discount_usd_cents=q.discount_usd_cents,
        coupon_code=q.coupon_code,
        delivery_fee_usd_cents=q.delivery_fee_usd_cents,
        free_delivery_from_usd_cents=free_from,
        total_usd_cents=q.total_usd_cents,
        total_bs_cents=q.total_bs_cents,
        rate=f"{q.rate:.4f}",
        problems=[ProblemOut(**p.__dict__) for p in q.problems],
    )


@router.post("/quote", response_model=QuoteOut)
async def get_quote(ctx: PublicTenant, draft: OrderDraft, request: Request) -> QuoteOut:
    """Total real del carrito. No crea nada; los problemas se devuelven para mostrarlos."""
    if draft.dropoff is not None:
        # Cada pin nuevo puede costar una consulta al proveedor de rutas.
        if await count(f"routeq:{client_ip(request)}", 60) > settings.route_quotes_per_ip_minute:
            raise HTTPException(
                status.HTTP_429_TOO_MANY_REQUESTS, "Moviste el pin muchas veces seguidas. Espera un minuto."
            )
    q = await quote(ctx, draft)
    return _quote_out(q, ctx.tenant.free_delivery_from_usd_cents, _delivery_out(ctx, draft, q))


@router.get("/slots", response_model=list[SlotOut])
async def slots(ctx: PublicTenant) -> list[SlotOut]:
    return [SlotOut(start=s, label=format_when(s), available=ok) for s, ok in await slot_availability(ctx)]


@router.post("/orders", response_model=OrderOut, status_code=status.HTTP_201_CREATED)
async def place_order(ctx: PublicTenant, data: OrderCreate, request: Request) -> OrderOut:
    q = await quote(ctx, data)
    if q.problems:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "message": q.problems[0].message,
                "problems": [ProblemOut(**p.__dict__).model_dump(mode="json") for p in q.problems],
            },
        )
    if data.send_via == "pasarela":
        # Solo al crear: un pedido que ya esperaba su pago se confirma aunque la tienda baje de plan.
        if not has(ctx.tenant, "online_payment") or await _r4_credentials(ctx) is None:
            raise HTTPException(status.HTTP_409_CONFLICT, "Esta tienda todavía no cobra con Pago Móvil en línea.")
        if data.payment_method != "pago_movil":
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "El cobro en línea es por Pago Móvil.")
        if not data.customer.cedula:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "Escribe la cédula de quien paga: con ella confirmamos tu pago solos.",
            )
    await order_limits.check(ctx, data.customer.phone, client_ip(request))
    channel = "web" if data.send_via == "pasarela" else "whatsapp"
    order = await create_order(ctx, data, q, channel=channel)
    await ctx.session.commit()
    if order.status == "new":
        await events.publish(ctx.tenant_id, "order.new", order_id=str(order.id), number=order.number)
    return await _order_out(ctx, order)


@router.get("/orders/{order_id}", response_model=OrderOut)
async def track_order(ctx: PublicTenant, order_id: uuid.UUID) -> OrderOut:
    order = await ctx.get_or_404(Order, order_id, "No encontramos ese pedido.")
    return await _order_out(ctx, order)


@router.post("/orders/{order_id}/reference", response_model=OrderOut)
async def attach_reference(
    ctx: PublicTenant, order_id: uuid.UUID, data: ReferenceIn, request: Request
) -> OrderOut:
    """El cliente pagó desde otra cédula (o el banco no la mandó): asocia el pago con la referencia
    completa y el teléfono desde el que pagó. Los intentos están limitados y todos los fallos dan el
    mismo mensaje, para que no se pueda adivinar ni reclamar el pago de otra persona."""
    order = await _pending_order(ctx, order_id)
    ip = client_ip(request)
    await _count_try(f"reftry:order:{order.id}", REFERENCE_TRIES_PER_ORDER)
    await _count_try(f"reftry:ip:{ip}", REFERENCE_TRIES_PER_IP)

    ref = "".join(ch for ch in data.reference if ch.isdigit()).lstrip("0")
    phone = normalize_phone(data.payer_phone)
    if len(ref) < 6:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Escribe la referencia completa del pago, tal como aparece en tu banco.",
        )
    if phone is None:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY, "Escribe el teléfono desde el que pagaste, por ejemplo 0414-555-1234."
        )
    payment = (
        await ctx.session.execute(
            ctx.select(Payment)
            .where(
                Payment.method == "pago_movil",
                Payment.status == "unmatched",
                func.ltrim(Payment.reference, "0") == ref,
                Payment.amount_bs_cents == order.total_bs_cents,
            )
            .order_by(Payment.received_at.desc())
            .limit(1)
            .with_for_update()
        )
    ).scalar_one_or_none()
    # El teléfono se exige si el banco lo mandó; la respuesta es la misma falle lo que falle.
    if payment is None or (payment.payer_phone and payment.payer_phone != phone):
        raise HTTPException(status.HTTP_404_NOT_FOUND, _NO_MATCH)
    mark_paid(order, payment, datetime.now(TZ))
    await ctx.session.commit()
    await events.publish(ctx.tenant_id, "order.paid", order_id=str(order.id), number=order.number)
    return await _order_out(ctx, order)


@router.post("/orders/{order_id}/refresh-rate", response_model=OrderOut)
async def refresh_rate(ctx: PublicTenant, order_id: uuid.UUID) -> OrderOut:
    """Venció la tasa congelada antes de pagar: se recalcula el monto en Bs (en $ sigue igual)."""
    order = await _pending_order(ctx, order_id)
    now = datetime.now(TZ)
    if order.rate_locked_until is None or order.rate_locked_until < now:
        rate = await current_rate(ctx.session, now.date())
        order.rate = rate.rate
        order.total_bs_cents = usd_to_bs_cents(order.total_usd_cents, rate.rate)
        order.rate_locked_until = now + timedelta(minutes=settings.rate_lock_minutes)
        await ctx.session.commit()
    return await _order_out(ctx, order)


async def _pending_order(ctx: PublicTenant, order_id: uuid.UUID) -> Order:
    order = await ctx.get_or_404(Order, order_id, "No encontramos ese pedido.")
    if order.status != "pending_payment":
        raise HTTPException(status.HTTP_409_CONFLICT, "Este pedido ya está pagado.")
    return order


async def _r4_credentials(ctx: PublicTenant) -> R4Credentials | None:
    if ctx.tenant.payment_mode != "r4":
        return None
    return (await ctx.session.execute(ctx.select(R4Credentials))).scalar_one_or_none()


WHATSAPP_LINK_WINDOW = timedelta(minutes=30)


def _mask_cedula(cedula: str | None) -> str | None:
    """«V12345678» → «V-•••••678»: el cliente reconoce la suya, otro no la aprende."""
    if not cedula:
        return None
    letter, digits = (cedula[0], cedula[1:]) if cedula[0].isalpha() else ("", cedula)
    return f"{letter + '-' if letter else ''}{'•' * max(len(digits) - 3, 3)}{digits[-3:]}"


def _mask_tail(value: str) -> str:
    return "••••" + value[-4:]


async def _count_try(key: str, limit: int) -> None:
    """Cuenta un intento en una ventana de una hora; al pasar el límite responde 429.
    Sin Redis no se puede contar, y se prefiere frenar a dejar pasar intentos sin límite."""
    try:
        tries = await events.redis().incr(key)
        if tries == 1:
            await events.redis().expire(key, 3600)
    except Exception as exc:  # noqa: BLE001 - Redis caído
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, "No pudimos revisar el pago ahora. Intenta en un minuto."
        ) from exc
    if tries > limit:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "Hiciste demasiados intentos. Espera una hora o escribe al restaurante con tu comprobante.",
        )


async def _order_out(ctx: PublicTenant, order: Order) -> OrderOut:
    zone = await ctx.get(DeliveryZone, order.delivery_zone_id) if order.delivery_zone_id else None
    zone_name = zone.name if zone else None
    payment_info = None
    if order.channel == "web" and order.payment_method == "pago_movil":
        # Aunque la tienda haya apagado el cobro en línea: este pedido ya estaba esperando su pago.
        cred = (await ctx.session.execute(ctx.select(R4Credentials))).scalar_one_or_none()
        paid = (
            await ctx.session.execute(
                ctx.select(Payment).where(Payment.order_id == order.id, Payment.status == "confirmed").limit(1)
            )
        ).scalar_one_or_none()
        now = datetime.now(TZ)
        payment_info = PaymentInfo(
            status="confirmed" if paid else "pending",
            amount_bs_cents=order.total_bs_cents,
            rate=f"{order.rate:.4f}",
            locked_until=order.rate_locked_until,
            expired=order.rate_locked_until is not None and order.rate_locked_until < now and not paid,
            bank_label="R4 Banco Microfinanciero (0169)",
            commerce_phone=format_phone(cred.commerce_phone) if cred else "",
            rif=ctx.tenant.rif,
            payer_cedula=_mask_cedula(order.payer_cedula),
            reference=_mask_tail(paid.reference) if paid else None,
        )
    # El enlace del pedido puede reenviarse: el mensaje de WhatsApp (con dirección y teléfono)
    # solo se entrega en los primeros minutos, que es cuando el cliente lo necesita.
    created = order.created_at or datetime.now(TZ)
    fresh = datetime.now(TZ) - created < WHATSAPP_LINK_WINDOW
    wa = None
    if ctx.tenant.whatsapp and fresh:
        text = whatsapp_message(ctx.tenant, order, zone_name)
        wa = f"https://wa.me/{ctx.tenant.whatsapp}?text={urlquote(text)}"
    return OrderOut(
        id=order.id,
        number=order.number,
        status=order.status,
        channel=order.channel,
        fulfillment=order.fulfillment,
        created_at=order.created_at or datetime.now(TZ),
        scheduled_for=order.scheduled_for,
        when_label=format_when(order.scheduled_for) if order.scheduled_for else "Lo antes posible",
        lines=[
            LineOut(
                product_id=i.product_id,
                name=i.name,
                quantity=i.quantity,
                unit_price_usd_cents=i.unit_price_usd_cents,
                options=i.options,
                note=i.note,
                line_total_usd_cents=i.line_total_usd_cents,
            )
            for i in order.items
        ],
        subtotal_usd_cents=order.subtotal_usd_cents,
        discount_usd_cents=order.discount_usd_cents,
        coupon_code=order.coupon_code,
        delivery_fee_usd_cents=order.delivery_fee_usd_cents,
        total_usd_cents=order.total_usd_cents,
        total_bs_cents=order.total_bs_cents,
        rate=f"{order.rate:.4f}",
        zone_name=delivery_label(order, zone_name),
        address=None,  # nunca en la página pública: la tienda la ve en su panel
        customer_name=order.customer_name.split()[0] if order.customer_name.strip() else "",
        payment_label=PAYMENT_LABELS.get(order.payment_method, order.payment_method),
        whatsapp_url=wa,
        payment=payment_info,
        delivery_stage=order.delivery_stage,
        delivery_pin=order.delivery_pin if order.status not in tracking.CLOSED else None,
        map=tracking.order_map(order),
    )
