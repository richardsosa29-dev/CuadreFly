"""Tienda pública del cliente final: datos de la tienda, menú y detalle de plato."""

import uuid
from datetime import date, datetime

from fastapi import APIRouter
from pydantic import BaseModel

from .. import delivery_pricing
from ..config import settings
from ..hours import TZ, store_status
from ..models import BusinessHours, Category, Product, R4Credentials
from ..money import usd_to_bs_cents
from ..plans import has, usable_zones
from ..rates import current_rate, rate_str
from ..tenancy import PublicTenant

router = APIRouter(prefix="/api/public/stores/{slug}", tags=["tienda"])


class RateOut(BaseModel):
    value: str
    day: date


class ZoneOut(BaseModel):
    id: uuid.UUID
    name: str
    fee_usd_cents: int
    fee_bs_cents: int
    eta_minutes: int


class GpsOut(BaseModel):
    lat: float
    lng: float
    radius_km: float


class StoreOut(BaseModel):
    slug: str
    name: str
    tagline: str | None
    cuisine: str | None
    logo_url: str | None
    cover_url: str | None
    brand_color: str
    template: str
    whatsapp: str | None
    address: str | None
    city: str | None
    payment_mode: str
    delivery_enabled: bool
    pickup_enabled: bool
    scheduling_enabled: bool
    prep_minutes: int
    min_order_usd_cents: int
    free_delivery_from_usd_cents: int | None
    is_open: bool
    next_open_at: datetime | None
    closed_message: str | None
    zones: list[ZoneOut]
    gps: GpsOut | None  # delivery por ruta: el cliente marca su pin
    # Cobro en línea con Pago Móvil conciliado (R4 conectado).
    online_payment: bool
    # Demo: muestra el botón para simular el pago desde el banco.
    payment_simulator: bool


class ProductCard(BaseModel):
    id: uuid.UUID
    name: str
    description: str | None
    price_usd_cents: int
    price_bs_cents: int
    image_url: str | None
    is_available: bool
    tags: list[str]
    has_options: bool


class CategoryOut(BaseModel):
    id: uuid.UUID
    name: str
    products: list[ProductCard]


class StorefrontOut(BaseModel):
    store: StoreOut
    rate: RateOut
    categories: list[CategoryOut]


class OptionOut(BaseModel):
    id: uuid.UUID
    name: str
    price_delta_usd_cents: int
    price_delta_bs_cents: int
    is_available: bool


class OptionGroupOut(BaseModel):
    id: uuid.UUID
    name: str
    min_select: int
    max_select: int
    required: bool
    options: list[OptionOut]


class ProductDetailOut(ProductCard):
    option_groups: list[OptionGroupOut]


@router.get("", response_model=StorefrontOut)
async def storefront(ctx: PublicTenant) -> StorefrontOut:
    """Todo lo que la tienda necesita para pintar el inicio y el menú en una sola llamada."""
    s = ctx.session
    t = ctx.tenant
    rate = await current_rate(s, datetime.now(TZ).date())

    hours = (await s.execute(ctx.select(BusinessHours))).scalars().all()
    status_ = store_status(t, list(hours))

    zones = await usable_zones(ctx)
    pricing = await delivery_pricing.active(ctx)

    categories = (
        await s.execute(ctx.select(Category).where(Category.is_active).order_by(Category.position))
    ).scalars().all()
    products = (await s.execute(ctx.select(Product).order_by(Product.position))).scalars().all()
    r4 = (await s.execute(ctx.select(R4Credentials))).scalar_one_or_none()
    online = has(t, "online_payment") and t.payment_mode == "r4" and r4 is not None

    by_cat: dict[uuid.UUID, list[ProductCard]] = {c.id: [] for c in categories}
    for p in products:
        if p.category_id in by_cat:
            by_cat[p.category_id].append(_card(p, rate.rate))

    return StorefrontOut(
        store=StoreOut(
            slug=t.slug,
            name=t.name,
            tagline=t.tagline,
            cuisine=t.cuisine,
            logo_url=t.logo_url,
            cover_url=t.cover_url,
            brand_color=t.brand_color,
            template=t.template,
            whatsapp=t.whatsapp,
            address=t.address,
            city=t.city,
            payment_mode=t.payment_mode,
            delivery_enabled=t.delivery_enabled,
            pickup_enabled=t.pickup_enabled,
            scheduling_enabled=t.scheduling_enabled,
            prep_minutes=t.prep_minutes,
            min_order_usd_cents=t.min_order_usd_cents,
            free_delivery_from_usd_cents=t.free_delivery_from_usd_cents,
            is_open=status_.is_open,
            next_open_at=status_.next_open_at,
            closed_message=status_.message,
            zones=[
                ZoneOut(
                    id=z.id,
                    name=z.name,
                    fee_usd_cents=z.fee_usd_cents,
                    fee_bs_cents=usd_to_bs_cents(z.fee_usd_cents, rate.rate),
                    eta_minutes=z.eta_minutes,
                )
                for z in zones
            ],
            gps=GpsOut(lat=pricing.store_lat, lng=pricing.store_lng, radius_km=float(pricing.max_delivery_radius_km))
            if pricing
            else None,
            online_payment=online,
            payment_simulator=online and settings.r4_mode == "simulator" and r4.environment == "simulator",
        ),
        rate=RateOut(value=rate_str(rate.rate), day=rate.day),
        categories=[CategoryOut(id=c.id, name=c.name, products=by_cat[c.id]) for c in categories if by_cat[c.id]],
    )


@router.get("/products/{product_id}", response_model=ProductDetailOut)
async def product_detail(ctx: PublicTenant, product_id: uuid.UUID) -> ProductDetailOut:
    product = await ctx.get_or_404(Product, product_id, "Este plato ya no está en el menú.")
    rate = await current_rate(ctx.session, datetime.now(TZ).date())
    card = _card(product, rate.rate)
    return ProductDetailOut(
        **card.model_dump(),
        option_groups=[
            OptionGroupOut(
                id=g.id,
                name=g.name,
                min_select=g.min_select,
                max_select=g.max_select,
                required=g.required,
                options=[
                    OptionOut(
                        id=o.id,
                        name=o.name,
                        price_delta_usd_cents=o.price_delta_usd_cents,
                        price_delta_bs_cents=usd_to_bs_cents(o.price_delta_usd_cents, rate.rate),
                        is_available=o.is_available,
                    )
                    for o in g.options
                ],
            )
            for g in product.option_groups
        ],
    )


def _card(p: Product, rate) -> ProductCard:  # noqa: ANN001
    return ProductCard(
        id=p.id,
        name=p.name,
        description=p.description,
        price_usd_cents=p.price_usd_cents,
        price_bs_cents=usd_to_bs_cents(p.price_usd_cents, rate),
        image_url=p.image_url,
        is_available=p.is_available,
        tags=p.tags or [],
        has_options=bool(p.option_groups),
    )

