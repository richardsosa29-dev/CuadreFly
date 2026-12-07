"""Compra en la tienda: cotización, franjas, creación del pedido y seguimiento."""

import uuid
from datetime import datetime, timedelta
from urllib.parse import quote as urlquote

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field

from .. import events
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
    format_phone,
    quote,
    slot_availability,
    whatsapp_message,
)
from ..r4.reconcile import mark_paid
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


class QuoteOut(BaseModel):
    lines: list[LineOut]
    subtotal_usd_cents: int
    discount_usd_cents: int
    coupon_code: str | None
    delivery_fee_usd_cents: int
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


class ReferenceIn(BaseModel):
    reference: str = Field(min_length=4, max_length=20)


def _quote_out(q: Quote, free_from: int | None) -> QuoteOut:
    return QuoteOut(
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
async def get_quote(ctx: PublicTenant, draft: OrderDraft) -> QuoteOut:
    """Total real del carrito. No crea nada; los problemas se devuelven para mostrarlos."""
    q = await quote(ctx, draft)
    return _quote_out(q, ctx.tenant.free_delivery_from_usd_cents)


@router.get("/slots", response_model=list[SlotOut])
async def slots(ctx: PublicTenant) -> list[SlotOut]:
    return [SlotOut(start=s, label=format_when(s), available=ok) for s, ok in await slot_availability(ctx)]


@router.post("/orders", response_model=OrderOut, status_code=status.HTTP_201_CREATED)
async def place_order(ctx: PublicTenant, data: OrderCreate) -> OrderOut:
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
        if await _r4_credentials(ctx) is None:
            raise HTTPException(status.HTTP_409_CONFLICT, "Esta tienda todavía no cobra con Pago Móvil en línea.")
        if data.payment_method != "pago_movil":
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "El cobro en línea es por Pago Móvil.")
        if not data.customer.cedula:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "Escribe la cédula de quien paga: con ella confirmamos tu pago solos.",
            )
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
async def attach_reference(ctx: PublicTenant, order_id: uuid.UUID, data: ReferenceIn) -> OrderOut:
    """El cliente pagó desde otra cédula (o el banco no la mandó): asocia el pago por su referencia."""
    order = await _pending_order(ctx, order_id)
    ref = "".join(ch for ch in data.reference if ch.isdigit())
    if len(ref) < 4:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Escribe el número de referencia del pago.")
    # Los bancos muestran a veces solo los últimos dígitos: se acepta el final de la referencia.
    candidates = (
        await ctx.session.execute(
            ctx.select(Payment)
            .where(Payment.method == "pago_movil", Payment.reference.endswith(ref))
            .order_by(Payment.received_at.desc())
            .limit(2)
            .with_for_update()
        )
    ).scalars().all()
    if not candidates:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            "Aún no vemos ese pago. Si acabas de pagar, espera un minuto e intenta de nuevo, o escribe al restaurante.",
        )
    if len(candidates) > 1:
        raise HTTPException(status.HTTP_409_CONFLICT, "Escribe la referencia completa, tal como aparece en tu banco.")
    payment = candidates[0]
    if payment.status != "unmatched":
        raise HTTPException(status.HTTP_409_CONFLICT, "Ese pago ya está asociado a otro pedido. Escribe al restaurante.")
    if payment.amount_bs_cents != order.total_bs_cents:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Ese pago fue por {_bs(payment.amount_bs_cents)} y tu pedido es de {_bs(order.total_bs_cents)}. "
            "Escribe al restaurante para resolverlo.",
        )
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


def _bs(cents: int) -> str:
    return "Bs. " + f"{cents // 100:,}".replace(",", ".") + f",{cents % 100:02d}"


async def _order_out(ctx: PublicTenant, order: Order) -> OrderOut:
    zone = await ctx.get(DeliveryZone, order.delivery_zone_id) if order.delivery_zone_id else None
    zone_name = zone.name if zone else None
    payment_info = None
    if order.channel == "web" and order.payment_method == "pago_movil":
        cred = await _r4_credentials(ctx)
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
            payer_cedula=order.payer_cedula,
            reference=paid.reference if paid else None,
        )
    wa = None
    if ctx.tenant.whatsapp:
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
        zone_name=zone_name,
        address=order.address,
        customer_name=order.customer_name,
        payment_label=PAYMENT_LABELS.get(order.payment_method, order.payment_method),
        whatsapp_url=wa,
        payment=payment_info,
    )
