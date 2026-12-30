"""Panel del restaurante. Cada ruta recibe el comercio en la URL y `PanelTenant` verifica el acceso."""

import uuid
from datetime import date, datetime, time, timedelta
from typing import Literal

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select

from .. import events, settlement, tracking
from ..hours import TZ, format_when
from ..models import AuditEvent, Category, DeliveryZone, ExchangeRate, Order, Payment, Product, RiderProfile
from ..orders import PAYMENT_LABELS, OrderCreate, create_order, delivery_label, format_phone, map_link, payment_label, quote
from ..plans import PLAN_FEATURES, PLAN_NAMES, Feature, Plan, require
from ..rates import rate_str
from ..tenancy import CASHIERS, MANAGERS, PanelTenant, TenantContext

router = APIRouter(prefix="/api/panel/{slug}", tags=["panel"])


class PlanOut(BaseModel):
    plan: Plan
    name: str
    features: list[Feature]


@router.get("/plan", response_model=PlanOut)
async def plan(ctx: PanelTenant) -> PlanOut:
    p = ctx.tenant.plan
    return PlanOut(plan=p, name=PLAN_NAMES[p], features=sorted(PLAN_FEATURES[p]))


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
    if data.price_usd_cents is not None and data.price_usd_cents != product.price_usd_cents:
        ctx.require_role(MANAGERS, "Solo el dueño o el gerente pueden cambiar precios.")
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
# La cocina prepara: no cancela, no entrega ni cobra.
KITCHEN_STATUSES = {"preparing", "ready"}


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
    map_url: str | None  # el pin del cliente, si el delivery es por GPS
    notes: str | None
    payment_label: str
    paid: bool  # confirmado por el banco
    rider_id: uuid.UUID | None
    rider_name: str | None
    delivery_stage: str | None
    delivery_note: str | None  # lo que anotó el motorizado al entregar
    driver: tracking.DriverPosition | None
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
    return await _orders(ctx, list(rows))


class ManualOrderIn(OrderCreate):
    """Pedido tomado por teléfono o en el mostrador. `send_via` no aplica: el pago se cobra en caja."""


@router.post("/orders", response_model=PanelOrder, status_code=status.HTTP_201_CREATED)
async def create_manual_order(ctx: PanelTenant, data: ManualOrderIn) -> PanelOrder:
    """La caja carga un pedido que no vino por la tienda. Entra directo a «Nuevos». El horario y el
    pedido mínimo son reglas de la tienda en línea y no aplican aquí; el menú, las zonas y los cupones sí."""
    ctx.require_role(CASHIERS, "Los pedidos manuales los cargan el dueño, el gerente o la caja.")
    q = await quote(ctx, data)
    q.problems = [p for p in q.problems if p.code not in ("closed", "below_minimum")]
    if q.problems:
        raise HTTPException(status.HTTP_409_CONFLICT, q.problems[0].message)
    order = await create_order(ctx, data, q, channel="manual")
    ctx.session.add(
        AuditEvent(
            tenant_id=ctx.tenant_id,
            actor_user_id=ctx.user_id,
            action="order.manual_created",
            data={"order_id": str(order.id), "number": order.number, "total_usd_cents": order.total_usd_cents},
        )
    )
    await ctx.session.commit()
    await ctx.session.refresh(order)
    await events.publish(ctx.tenant_id, "order.new", order_id=str(order.id), number=order.number)
    return (await _orders(ctx, [order]))[0]


@router.patch("/orders/{order_id}", response_model=PanelOrder)
async def set_status(ctx: PanelTenant, order_id: uuid.UUID, data: StatusPatch) -> PanelOrder:
    order = await ctx.get_or_404(Order, order_id, "Ese pedido no existe.")
    await ctx.session.refresh(order, with_for_update=True)  # el motorizado puede estar cerrándolo a la vez
    if ctx.role == "kitchen" and data.status not in KITCHEN_STATUSES:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "La cocina solo pasa pedidos a «En preparación» y «Listo»."
        )
    allowed = NEXT_STATUS.get(order.status, set())
    if data.status not in allowed:
        raise HTTPException(status.HTTP_409_CONFLICT, "Ese cambio de estado no es posible para este pedido.")
    if data.status == "on_the_way" and order.fulfillment != "delivery":
        raise HTTPException(status.HTTP_409_CONFLICT, "Un pedido de pick-up no sale en camino.")
    tracking.set_status(order, data.status)
    await settlement.record_delivery(ctx.session, order)
    await ctx.session.commit()
    await tracking.announce(order)
    return (await _orders(ctx, [order]))[0]


# --- Pagos -------------------------------------------------------------------------


class PanelPayment(BaseModel):
    id: uuid.UUID
    method: str
    status: str
    amount_bs_cents: int
    payer_cedula: str | None
    payer_phone: str | None
    payer_bank: str | None
    reference: str | None
    received_at: datetime
    order_id: uuid.UUID | None
    order_number: int | None


@router.get("/payments", response_model=list[PanelPayment])
async def payments(ctx: PanelTenant) -> list[PanelPayment]:
    """Movimientos de hoy, más los pagos sin pedido que sigan pendientes de días anteriores."""
    ctx.require_role(CASHIERS, "Los pagos los ven el dueño, el gerente y la caja.")
    start_of_day = datetime.now(TZ).replace(hour=0, minute=0, second=0, microsecond=0)
    rows = (
        await ctx.session.execute(
            ctx.select(Payment, Order.number)
            .outerjoin(Order, Order.id == Payment.order_id)
            .where(or_(Payment.received_at >= start_of_day, Payment.status == "unmatched"))
            .order_by(Payment.received_at.desc())
            .limit(300)
        )
    ).all()
    return [
        PanelPayment(
            id=p.id,
            method=p.method,
            status=p.status,
            amount_bs_cents=p.amount_bs_cents,
            payer_cedula=p.payer_cedula,
            payer_phone=format_phone(p.payer_phone) if p.payer_phone else None,
            payer_bank=p.payer_bank,
            reference=p.reference,
            received_at=p.received_at,
            order_id=p.order_id,
            order_number=number,
        )
        for p, number in rows
    ]


# --- Caja --------------------------------------------------------------------------

COUNTED = ("new", "preparing", "ready", "on_the_way", "delivered")


class MethodTotal(BaseModel):
    method: str
    label: str
    orders: int
    usd_cents: int
    bs_cents: int
    # Parte de lo anterior confirmada sola por R4; el resto lo verifica el comercio.
    confirmed_bs_cents: int


class TopProduct(BaseModel):
    name: str
    quantity: int
    usd_cents: int


class HourBucket(BaseModel):
    hour: int
    orders: int
    usd_cents: int


class CashSummary(BaseModel):
    day: date
    rate: str | None
    orders: int
    sales_usd_cents: int
    sales_bs_cents: int
    average_usd_cents: int
    discounts_usd_cents: int
    delivery_fees_usd_cents: int
    delivery_orders: int
    pickup_orders: int
    delivered_orders: int
    cancelled_orders: int
    cancelled_usd_cents: int
    pending_payment_orders: int
    unmatched_payments: int
    unmatched_bs_cents: int
    by_method: list[MethodTotal]
    by_hour: list[HourBucket]
    top_products: list[TopProduct]


@router.get("/summary", response_model=CashSummary)
async def summary(ctx: PanelTenant, day: date | None = None) -> CashSummary:
    """Cierre de caja de un día (hora de Caracas). Cuenta los pedidos aceptados, no los
    cancelados ni los que esperan su Pago Móvil; cada uno en Bs a la tasa con que se hizo."""
    ctx.require_role(MANAGERS, "El cierre de caja lo ven el dueño y el gerente.")
    require(ctx.tenant, "cash", "La caja del día viene con el plan Crece.")
    day = day or datetime.now(TZ).date()
    start = datetime.combine(day, time.min, TZ)
    end = start + timedelta(days=1)
    in_day = (Order.created_at >= start, Order.created_at < end)

    rows = (await ctx.session.execute(ctx.select(Order).where(*in_day))).scalars().all()
    counted = [o for o in rows if o.status in COUNTED]
    cancelled = [o for o in rows if o.status == "cancelled"]

    methods: dict[str, MethodTotal] = {}
    hours: dict[int, HourBucket] = {}
    products: dict[str, TopProduct] = {}
    for o in counted:
        m = methods.setdefault(
            o.payment_method,
            MethodTotal(
                method=o.payment_method,
                label=PAYMENT_LABELS.get(o.payment_method, o.payment_method),
                orders=0,
                usd_cents=0,
                bs_cents=0,
                confirmed_bs_cents=0,
            ),
        )
        m.orders += 1
        m.usd_cents += o.total_usd_cents
        m.bs_cents += o.total_bs_cents
        if o.paid_at:
            m.confirmed_bs_cents += o.total_bs_cents
        h = o.created_at.astimezone(TZ).hour
        bucket = hours.setdefault(h, HourBucket(hour=h, orders=0, usd_cents=0))
        bucket.orders += 1
        bucket.usd_cents += o.total_usd_cents
        for i in o.items:
            p = products.setdefault(i.name, TopProduct(name=i.name, quantity=0, usd_cents=0))
            p.quantity += i.quantity
            p.usd_cents += i.line_total_usd_cents

    unmatched = (
        await ctx.session.execute(
            select(func.count(), func.coalesce(func.sum(Payment.amount_bs_cents), 0)).where(
                Payment.tenant_id == ctx.tenant_id,
                Payment.status == "unmatched",
                Payment.received_at >= start,
                Payment.received_at < end,
            )
        )
    ).one()
    rate = (
        await ctx.session.execute(select(ExchangeRate.rate).where(ExchangeRate.day == day))
    ).scalar_one_or_none()

    sales_usd = sum(o.total_usd_cents for o in counted)
    return CashSummary(
        day=day,
        rate=rate_str(rate) if rate is not None else None,
        orders=len(counted),
        sales_usd_cents=sales_usd,
        sales_bs_cents=sum(o.total_bs_cents for o in counted),
        average_usd_cents=round(sales_usd / len(counted)) if counted else 0,
        discounts_usd_cents=sum(o.discount_usd_cents for o in counted),
        delivery_fees_usd_cents=sum(o.delivery_fee_usd_cents for o in counted),
        delivery_orders=sum(1 for o in counted if o.fulfillment == "delivery"),
        pickup_orders=sum(1 for o in counted if o.fulfillment == "pickup"),
        delivered_orders=sum(1 for o in counted if o.status == "delivered"),
        cancelled_orders=len(cancelled),
        cancelled_usd_cents=sum(o.total_usd_cents for o in cancelled),
        pending_payment_orders=sum(1 for o in rows if o.status == "pending_payment"),
        unmatched_payments=unmatched[0],
        unmatched_bs_cents=unmatched[1],
        by_method=sorted(methods.values(), key=lambda m: -m.usd_cents),
        by_hour=sorted(hours.values(), key=lambda b: b.hour),
        top_products=sorted(products.values(), key=lambda p: (-p.quantity, -p.usd_cents))[:5],
    )


async def _orders(ctx: TenantContext, rows: list[Order]) -> list[PanelOrder]:
    zones = {z.id: z.name for z in (await ctx.session.execute(ctx.select(DeliveryZone))).scalars()}
    ids = {o.rider_id for o in rows if o.rider_id}
    names = await ctx.session.execute(ctx.select(RiderProfile).where(RiderProfile.id.in_(ids))) if ids else []
    riders = {r.id: r.name for r in names.scalars()} if ids else {}
    return [_order(o, zones, riders) for o in rows]


def _order(o: Order, zones: dict[uuid.UUID, str], riders: dict[uuid.UUID, str]) -> PanelOrder:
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
        zone_name=delivery_label(o, zones.get(o.delivery_zone_id) if o.delivery_zone_id else None),
        map_url=map_link(o),
        address=o.address,
        notes=o.notes,
        payment_label=payment_label(o),
        paid=o.paid_at is not None,
        rider_id=o.rider_user_id,
        rider_name=riders.get(o.rider_id) if o.rider_id else None,
        delivery_stage=o.delivery_stage,
        delivery_note=o.delivery_note,
        driver=tracking.driver_position(o),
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
