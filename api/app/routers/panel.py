"""Panel del restaurante. Cada ruta recibe el comercio en la URL y `PanelTenant` verifica el acceso."""

import uuid
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import or_

from ..hours import TZ, format_when
from ..models import Category, DeliveryZone, Order, Product
from ..orders import PAYMENT_LABELS, format_phone
from ..tenancy import PanelTenant

router = APIRouter(prefix="/api/panel/{slug}", tags=["panel"])


class PanelProduct(BaseModel):
    id: uuid.UUID
    category_id: uuid.UUID
    name: str
    price_usd_cents: int
    is_available: bool
    tags: list[str]


class PanelCategory(BaseModel):
    id: uuid.UUID
    name: str
    products: list[PanelProduct]


class ProductPatch(BaseModel):
    price_usd_cents: int | None = Field(default=None, ge=0, le=100_000_00)
    is_available: bool | None = None


@router.get("/menu", response_model=list[PanelCategory])
async def menu(ctx: PanelTenant) -> list[PanelCategory]:
    cats = (await ctx.session.execute(ctx.select(Category).order_by(Category.position))).scalars().all()
    prods = (await ctx.session.execute(ctx.select(Product).order_by(Product.position))).scalars().all()
    by_cat: dict[uuid.UUID, list[PanelProduct]] = {c.id: [] for c in cats}
    for p in prods:
        by_cat.setdefault(p.category_id, []).append(_out(p))
    return [PanelCategory(id=c.id, name=c.name, products=by_cat[c.id]) for c in cats]


@router.patch("/products/{product_id}", response_model=PanelProduct)
async def update_product(ctx: PanelTenant, product_id: uuid.UUID, data: ProductPatch) -> PanelProduct:
    product = await ctx.get_or_404(Product, product_id, "Este producto no existe.")
    if data.price_usd_cents is not None:
        product.price_usd_cents = data.price_usd_cents
    if data.is_available is not None:
        product.is_available = data.is_available
    await ctx.session.commit()
    await ctx.session.refresh(product)
    return _out(product)


# --- Pedidos -----------------------------------------------------------------------

ACTIVE = ("new", "preparing", "ready", "on_the_way")
NEXT_STATUS: dict[str, set[str]] = {
    "pending_payment": {"new", "cancelled"},
    "new": {"preparing", "cancelled"},
    "preparing": {"ready", "cancelled"},
    "ready": {"on_the_way", "delivered"},
    "on_the_way": {"delivered"},
}


class PanelOrderItem(BaseModel):
    name: str
    quantity: int
    options: list[str]
    note: str | None


class PanelOrder(BaseModel):
    id: uuid.UUID
    number: int
    status: str
    channel: str
    fulfillment: str
    created_at: datetime
    scheduled_for: datetime | None
    when_label: str
    customer_name: str
    customer_phone: str
    zone_name: str | None
    address: str | None
    notes: str | None
    payment_label: str
    total_usd_cents: int
    total_bs_cents: int
    items: list[PanelOrderItem]


class StatusPatch(BaseModel):
    status: Literal["new", "preparing", "ready", "on_the_way", "delivered", "cancelled"]


@router.get("/orders", response_model=list[PanelOrder])
async def orders(ctx: PanelTenant) -> list[PanelOrder]:
    """Pedidos activos y los cerrados de hoy, del más viejo al más nuevo."""
    start_of_day = datetime.now(TZ).replace(hour=0, minute=0, second=0, microsecond=0)
    stmt = (
        ctx.select(Order)
        .where(or_(Order.status.in_(ACTIVE), Order.created_at >= start_of_day))
        .order_by(Order.created_at)
        .limit(300)
    )
    rows = (await ctx.session.execute(stmt)).scalars().all()
    zones = {z.id: z.name for z in (await ctx.session.execute(ctx.select(DeliveryZone))).scalars()}
    return [_order(o, zones) for o in rows]


@router.patch("/orders/{order_id}", response_model=PanelOrder)
async def set_status(ctx: PanelTenant, order_id: uuid.UUID, data: StatusPatch) -> PanelOrder:
    order = await ctx.get_or_404(Order, order_id, "Ese pedido no existe.")
    allowed = NEXT_STATUS.get(order.status, set())
    if data.status not in allowed:
        raise HTTPException(status.HTTP_409_CONFLICT, "Ese cambio de estado no es posible para este pedido.")
    if data.status == "on_the_way" and order.fulfillment != "delivery":
        raise HTTPException(status.HTTP_409_CONFLICT, "Un pedido de pick-up no sale en camino.")
    order.status = data.status
    await ctx.session.commit()
    zones = {z.id: z.name for z in (await ctx.session.execute(ctx.select(DeliveryZone))).scalars()}
    return _order(order, zones)


def _order(o: Order, zones: dict[uuid.UUID, str]) -> PanelOrder:
    return PanelOrder(
        id=o.id,
        number=o.number,
        status=o.status,
        channel=o.channel,
        fulfillment=o.fulfillment,
        created_at=o.created_at,
        scheduled_for=o.scheduled_for,
        when_label=format_when(o.scheduled_for) if o.scheduled_for else "Lo antes posible",
        customer_name=o.customer_name,
        customer_phone=format_phone(o.customer_phone),
        zone_name=zones.get(o.delivery_zone_id) if o.delivery_zone_id else None,
        address=o.address,
        notes=o.notes,
        payment_label=PAYMENT_LABELS.get(o.payment_method, o.payment_method),
        total_usd_cents=o.total_usd_cents,
        total_bs_cents=o.total_bs_cents,
        items=[
            PanelOrderItem(
                name=i.name, quantity=i.quantity, options=[opt["name"] for opt in i.options], note=i.note
            )
            for i in o.items
        ],
    )


def _out(p: Product) -> PanelProduct:
    return PanelProduct(
        id=p.id,
        category_id=p.category_id,
        name=p.name,
        price_usd_cents=p.price_usd_cents,
        is_available=p.is_available,
        tags=p.tags or [],
    )
