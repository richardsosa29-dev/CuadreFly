"""Compra en la tienda: cotización, franjas, creación del pedido y seguimiento."""

import uuid
from datetime import datetime
from urllib.parse import quote as urlquote

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel

from ..hours import TZ, format_when
from ..models import DeliveryZone, Order
from ..orders import (
    PAYMENT_LABELS,
    OrderCreate,
    OrderDraft,
    Quote,
    create_order,
    quote,
    slot_availability,
    whatsapp_message,
)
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
    # Por ahora todos los pedidos salen por WhatsApp; el Pago Móvil conciliado llega con R4.
    order = await create_order(ctx, data, q, channel="whatsapp")
    await ctx.session.commit()
    return await _order_out(ctx, order)


@router.get("/orders/{order_id}", response_model=OrderOut)
async def track_order(ctx: PublicTenant, order_id: uuid.UUID) -> OrderOut:
    order = await ctx.get_or_404(Order, order_id, "No encontramos ese pedido.")
    return await _order_out(ctx, order)


async def _order_out(ctx: PublicTenant, order: Order) -> OrderOut:
    zone = await ctx.get(DeliveryZone, order.delivery_zone_id) if order.delivery_zone_id else None
    zone_name = zone.name if zone else None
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
    )
