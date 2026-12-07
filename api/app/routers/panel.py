"""Panel del restaurante. Cada ruta recibe el comercio en la URL y `PanelTenant` verifica el acceso."""

import uuid

from fastapi import APIRouter
from pydantic import BaseModel, Field

from ..models import Category, Product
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


def _out(p: Product) -> PanelProduct:
    return PanelProduct(
        id=p.id,
        category_id=p.category_id,
        name=p.name,
        price_usd_cents=p.price_usd_cents,
        is_available=p.is_available,
        tags=p.tags or [],
    )
