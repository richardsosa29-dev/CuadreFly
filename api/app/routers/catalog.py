"""Editor del menú: categorías, platos, fotos y opciones. Solo dueño, gerente o superadmin.

La caja y la cocina siguen usando `panel.py` para marcar un plato como agotado.
"""

import uuid
from typing import Any

from fastapi import APIRouter, File, HTTPException, UploadFile, status
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import func, select

from ..media import delete_image, save_image
from ..models import AuditEvent, Category, Option, OptionGroup, Product
from ..tenancy import MANAGERS, PanelTenant, TenantContext

router = APIRouter(prefix="/api/panel/{slug}/catalog", tags=["menú"])

_ONLY_MANAGERS = "Solo el dueño o el gerente pueden editar el menú."
TAGS = {"mas_pedido", "nuevo", "descuento", "picante", "vegetariano"}
MAX_PRICE = 100_000_00


# --- Esquemas -----------------------------------------------------------------------


class OptionIO(BaseModel):
    id: uuid.UUID | None = None
    name: str = Field(min_length=1, max_length=80)
    price_delta_usd_cents: int = Field(default=0, ge=0, le=MAX_PRICE)
    is_available: bool = True

    @field_validator("name")
    @classmethod
    def _strip(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("Escribe el nombre de la opción.")
        return v


class GroupIO(BaseModel):
    id: uuid.UUID | None = None
    name: str = Field(min_length=1, max_length=80)
    min_select: int = Field(default=0, ge=0, le=20)
    max_select: int = Field(default=1, ge=1, le=20)
    options: list[OptionIO] = Field(min_length=1, max_length=40)

    @field_validator("name")
    @classmethod
    def _strip(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("Escribe el nombre del grupo de opciones.")
        return v

    @model_validator(mode="after")
    def _limits(self) -> "GroupIO":
        if self.min_select > self.max_select:
            raise ValueError(f"«{self.name}»: el mínimo no puede ser mayor que el máximo.")
        if self.max_select > len(self.options):
            raise ValueError(f"«{self.name}»: se pueden elegir más opciones de las que hay.")
        return self


class ProductIn(BaseModel):
    category_id: uuid.UUID
    name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=500)
    price_usd_cents: int = Field(ge=0, le=MAX_PRICE)
    cost_usd_cents: int | None = Field(default=None, ge=0, le=MAX_PRICE)
    is_available: bool = True
    tags: list[str] = Field(default_factory=list, max_length=5)
    option_groups: list[GroupIO] = Field(default_factory=list, max_length=10)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("Escribe el nombre del plato.")
        return v

    @field_validator("description")
    @classmethod
    def _desc(cls, v: str | None) -> str | None:
        return (v or "").strip() or None

    @field_validator("tags")
    @classmethod
    def _tags(cls, v: list[str]) -> list[str]:
        unknown = set(v) - TAGS
        if unknown:
            raise ValueError(f"Etiqueta desconocida: {', '.join(sorted(unknown))}.")
        return list(dict.fromkeys(v))


class ProductOut(ProductIn):
    id: uuid.UUID
    image_url: str | None
    position: int


class CategoryIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    is_active: bool = True

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("Escribe el nombre de la categoría.")
        return v


class CategoryPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    is_active: bool | None = None


class CategoryOut(BaseModel):
    id: uuid.UUID
    name: str
    is_active: bool
    products: list[ProductOut]


class OrderIn(BaseModel):
    ids: list[uuid.UUID] = Field(max_length=500)


# --- Ayudantes ----------------------------------------------------------------------


def _audit(ctx: TenantContext, action: str, data: dict[str, Any]) -> None:
    ctx.session.add(AuditEvent(tenant_id=ctx.tenant_id, actor_user_id=ctx.user_id, action=action, data=data))


def _product_out(p: Product) -> ProductOut:
    return ProductOut(
        id=p.id,
        category_id=p.category_id,
        name=p.name,
        description=p.description,
        price_usd_cents=p.price_usd_cents,
        cost_usd_cents=p.cost_usd_cents,
        image_url=p.image_url,
        is_available=p.is_available,
        tags=list(p.tags or []),
        position=p.position,
        option_groups=[
            GroupIO(
                id=g.id,
                name=g.name,
                min_select=g.min_select,
                max_select=g.max_select,
                options=[
                    OptionIO(
                        id=o.id, name=o.name, price_delta_usd_cents=o.price_delta_usd_cents, is_available=o.is_available
                    )
                    for o in g.options
                ],
            )
            for g in p.option_groups
        ],
    )


async def _load_product(ctx: TenantContext, product_id: uuid.UUID) -> Product:
    p = (
        await ctx.session.execute(
            ctx.select(Product).where(Product.id == product_id).execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if p is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Este plato no existe.")
    return p


async def _next_position(ctx: TenantContext, model: type[Category] | type[Product], *where: Any) -> int:
    q = select(func.coalesce(func.max(model.position), -1)).where(model.tenant_id == ctx.tenant_id, *where)
    return int((await ctx.session.execute(q)).scalar_one()) + 1


def _apply_groups(ctx: TenantContext, product: Product, groups: list[GroupIO]) -> None:
    """Reemplaza los grupos de opciones conservando los ids que ya existían (los carritos abiertos siguen sirviendo)."""
    existing = {g.id: g for g in product.option_groups}
    kept: list[OptionGroup] = []
    for gi, gin in enumerate(groups):
        group = existing.get(gin.id) if gin.id else None
        old_opts = {o.id: o for o in group.options} if group is not None else {}
        if group is None:
            group = OptionGroup(tenant_id=ctx.tenant_id, name=gin.name, options=[])
        group.name, group.min_select, group.max_select, group.position = gin.name, gin.min_select, gin.max_select, gi
        opts: list[Option] = []
        for oi, oin in enumerate(gin.options):
            opt = old_opts.get(oin.id) if oin.id else None
            if opt is None:
                opt = Option(tenant_id=ctx.tenant_id, name=oin.name)
            opt.name = oin.name
            opt.price_delta_usd_cents = oin.price_delta_usd_cents
            opt.is_available = oin.is_available
            opt.position = oi
            opts.append(opt)
        group.options = opts
        kept.append(group)
    product.option_groups = kept


async def _check_category(ctx: TenantContext, category_id: uuid.UUID) -> None:
    await ctx.get_or_404(Category, category_id, "Esa categoría no existe.")


# --- Rutas --------------------------------------------------------------------------


@router.get("", response_model=list[CategoryOut])
async def catalog(ctx: PanelTenant) -> list[CategoryOut]:
    ctx.require_role(MANAGERS, _ONLY_MANAGERS)
    cats = (await ctx.session.execute(ctx.select(Category).order_by(Category.position))).scalars().all()
    prods = (await ctx.session.execute(ctx.select(Product).order_by(Product.position))).scalars().all()
    by_cat: dict[uuid.UUID, list[ProductOut]] = {c.id: [] for c in cats}
    for p in prods:
        if p.category_id in by_cat:
            by_cat[p.category_id].append(_product_out(p))
    return [CategoryOut(id=c.id, name=c.name, is_active=c.is_active, products=by_cat[c.id]) for c in cats]


@router.post("/categories", response_model=CategoryOut, status_code=status.HTTP_201_CREATED)
async def create_category(ctx: PanelTenant, data: CategoryIn) -> CategoryOut:
    ctx.require_role(MANAGERS, _ONLY_MANAGERS)
    cat = ctx.add(Category(name=data.name, is_active=data.is_active, position=await _next_position(ctx, Category)))
    await ctx.session.flush()
    _audit(ctx, "menu.category_created", {"id": str(cat.id), "name": cat.name})
    await ctx.session.commit()
    return CategoryOut(id=cat.id, name=cat.name, is_active=cat.is_active, products=[])


@router.put("/categories/order", status_code=status.HTTP_204_NO_CONTENT)
async def order_categories(ctx: PanelTenant, data: OrderIn) -> None:
    ctx.require_role(MANAGERS, _ONLY_MANAGERS)
    cats = {c.id: c for c in (await ctx.session.execute(ctx.select(Category))).scalars()}
    if set(data.ids) != set(cats) or len(data.ids) != len(cats):
        raise HTTPException(status.HTTP_409_CONFLICT, "El menú cambió. Recarga e intenta de nuevo.")
    for i, cid in enumerate(data.ids):
        cats[cid].position = i
    await ctx.session.commit()


@router.patch("/categories/{category_id}", response_model=CategoryOut)
async def update_category(ctx: PanelTenant, category_id: uuid.UUID, data: CategoryPatch) -> CategoryOut:
    ctx.require_role(MANAGERS, _ONLY_MANAGERS)
    cat = await ctx.get_or_404(Category, category_id, "Esa categoría no existe.")
    if data.name is not None and data.name.strip():
        cat.name = data.name.strip()
    if data.is_active is not None:
        cat.is_active = data.is_active
    _audit(ctx, "menu.category_updated", {"id": str(cat.id), **data.model_dump(exclude_none=True)})
    await ctx.session.commit()
    prods = (
        await ctx.session.execute(ctx.select(Product).where(Product.category_id == cat.id).order_by(Product.position))
    ).scalars()
    return CategoryOut(id=cat.id, name=cat.name, is_active=cat.is_active, products=[_product_out(p) for p in prods])


@router.delete("/categories/{category_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_category(ctx: PanelTenant, category_id: uuid.UUID) -> None:
    ctx.require_role(MANAGERS, _ONLY_MANAGERS)
    cat = await ctx.get_or_404(Category, category_id, "Esa categoría no existe.")
    count = (
        await ctx.session.execute(
            select(func.count())
            .select_from(Product)
            .where(Product.tenant_id == ctx.tenant_id, Product.category_id == cat.id)
        )
    ).scalar_one()
    if count:
        raise HTTPException(status.HTTP_409_CONFLICT, "Mueve o borra sus platos antes de borrar la categoría.")
    _audit(ctx, "menu.category_deleted", {"id": str(cat.id), "name": cat.name})
    await ctx.session.delete(cat)
    await ctx.session.commit()


@router.put("/categories/{category_id}/order", status_code=status.HTTP_204_NO_CONTENT)
async def order_products(ctx: PanelTenant, category_id: uuid.UUID, data: OrderIn) -> None:
    ctx.require_role(MANAGERS, _ONLY_MANAGERS)
    await _check_category(ctx, category_id)
    rows = (await ctx.session.execute(ctx.select(Product).where(Product.category_id == category_id))).scalars()
    prods = {p.id: p for p in rows}
    if set(data.ids) != set(prods) or len(data.ids) != len(prods):
        raise HTTPException(status.HTTP_409_CONFLICT, "El menú cambió. Recarga e intenta de nuevo.")
    for i, pid in enumerate(data.ids):
        prods[pid].position = i
    await ctx.session.commit()


@router.post("/products", response_model=ProductOut, status_code=status.HTTP_201_CREATED)
async def create_product(ctx: PanelTenant, data: ProductIn) -> ProductOut:
    ctx.require_role(MANAGERS, _ONLY_MANAGERS)
    await _check_category(ctx, data.category_id)
    product = ctx.add(
        Product(
            category_id=data.category_id,
            name=data.name,
            description=data.description,
            price_usd_cents=data.price_usd_cents,
            cost_usd_cents=data.cost_usd_cents,
            is_available=data.is_available,
            tags=data.tags,
            position=await _next_position(ctx, Product, Product.category_id == data.category_id),
            option_groups=[],
        )
    )
    _apply_groups(ctx, product, data.option_groups)
    await ctx.session.flush()
    _audit(ctx, "menu.product_created", {"id": str(product.id), "name": product.name})
    await ctx.session.commit()
    return _product_out(await _load_product(ctx, product.id))


@router.put("/products/{product_id}", response_model=ProductOut)
async def update_product(ctx: PanelTenant, product_id: uuid.UUID, data: ProductIn) -> ProductOut:
    ctx.require_role(MANAGERS, _ONLY_MANAGERS)
    product = await _load_product(ctx, product_id)
    if data.category_id != product.category_id:
        await _check_category(ctx, data.category_id)
        product.position = await _next_position(ctx, Product, Product.category_id == data.category_id)
    before = {"price_usd_cents": product.price_usd_cents, "name": product.name}
    product.category_id = data.category_id
    product.name = data.name
    product.description = data.description
    product.price_usd_cents = data.price_usd_cents
    product.cost_usd_cents = data.cost_usd_cents
    product.is_available = data.is_available
    product.tags = data.tags
    _apply_groups(ctx, product, data.option_groups)
    after = {"price_usd_cents": data.price_usd_cents, "name": data.name}
    _audit(ctx, "menu.product_updated", {"id": str(product.id), "before": before, "after": after})
    await ctx.session.commit()
    return _product_out(await _load_product(ctx, product_id))


@router.delete("/products/{product_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_product(ctx: PanelTenant, product_id: uuid.UUID) -> None:
    """Los pedidos guardan el nombre y el precio del plato: borrarlo no cambia los pedidos viejos."""
    ctx.require_role(MANAGERS, _ONLY_MANAGERS)
    product = await _load_product(ctx, product_id)
    _audit(ctx, "menu.product_deleted", {"id": str(product.id), "name": product.name})
    image = product.image_url
    await ctx.session.delete(product)
    await ctx.session.commit()
    delete_image(ctx.tenant_id, image)


@router.post("/products/{product_id}/image", response_model=ProductOut)
async def upload_product_image(ctx: PanelTenant, product_id: uuid.UUID, file: UploadFile = File(...)) -> ProductOut:
    ctx.require_role(MANAGERS, _ONLY_MANAGERS)
    product = await _load_product(ctx, product_id)
    url = await save_image(ctx.tenant_id, "product", file)
    old, product.image_url = product.image_url, url
    _audit(ctx, "menu.product_image", {"id": str(product.id)})
    await ctx.session.commit()
    delete_image(ctx.tenant_id, old)
    return _product_out(await _load_product(ctx, product_id))


@router.delete("/products/{product_id}/image", response_model=ProductOut)
async def delete_product_image(ctx: PanelTenant, product_id: uuid.UUID) -> ProductOut:
    ctx.require_role(MANAGERS, _ONLY_MANAGERS)
    product = await _load_product(ctx, product_id)
    old, product.image_url = product.image_url, None
    await ctx.session.commit()
    delete_image(ctx.tenant_id, old)
    return _product_out(await _load_product(ctx, product_id))
