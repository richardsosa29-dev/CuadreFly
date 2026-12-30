"""Superadmin de CuadreFly: alta de tiendas y su estado. Solo usuarios con `is_superadmin`."""

import re
import uuid
from datetime import time
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..models import AuditEvent, BusinessHours, Membership, Order, Product, Tenant, User
from ..orders import normalize_phone
from ..plans import MAX_BRANCHES, Plan
from ..security import CurrentUser, set_temp_password
from ..security import temp_password as new_temp_password

router = APIRouter(prefix="/api/admin", tags=["superadmin"])

SLUG_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$")
# Nombres que chocan con rutas o subdominios de la plataforma.
RESERVED_SLUGS = {"www", "api", "app", "admin", "panel", "banco", "t", "static", "assets", "soporte", "mail", "tiendas"}
COLOR_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")


async def superadmin(user: CurrentUser) -> User:
    if not user.is_superadmin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Esta sección es solo para el equipo de CuadreFly.")
    return user


Superadmin = Annotated[User, Depends(superadmin)]
Session = Annotated[AsyncSession, Depends(get_session)]


class TenantRow(BaseModel):
    slug: str
    name: str
    brand_color: str
    city: str | None
    plan: str
    status: str
    payment_mode: str
    products: int
    orders: int
    owners: list[str]
    custom_domain: str | None = None
    domain_status: str | None = None


class TenantCreate(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    slug: str = Field(max_length=40)
    brand_color: str = "#F05A2B"
    cuisine: str | None = Field(default=None, max_length=60)
    city: str | None = Field(default=None, max_length=80)
    whatsapp: str | None = None
    plan: Plan = "esencial"
    owner_name: str = Field(min_length=2, max_length=120)
    owner_email: str = Field(max_length=254)
    # Si el correo ya tiene cuenta, hay que confirmarlo para hacerlo dueño también de esta tienda.
    link_existing_user: bool = False

    @field_validator("name", "owner_name")
    @classmethod
    def _required(cls, v: str) -> str:
        if len(v.strip()) < 2:
            raise ValueError("Escribe al menos 2 letras.")
        return v.strip()

    @field_validator("cuisine", "city")
    @classmethod
    def _optional(cls, v: str | None) -> str | None:
        return (v.strip() or None) if v is not None else None

    @field_validator("slug")
    @classmethod
    def _slug(cls, v: str) -> str:
        v = v.strip().lower()
        if not SLUG_RE.match(v):
            raise ValueError("Usa de 3 a 40 letras minúsculas, números o guiones, sin guion al inicio ni al final.")
        if v in RESERVED_SLUGS:
            raise ValueError("Ese nombre está reservado por la plataforma.")
        return v

    @field_validator("brand_color")
    @classmethod
    def _color(cls, v: str) -> str:
        if not COLOR_RE.match(v):
            raise ValueError("El color va en formato #RRGGBB.")
        return v.upper()

    @field_validator("whatsapp")
    @classmethod
    def _whatsapp(cls, v: str | None) -> str | None:
        if not v or not v.strip():
            return None
        phone = normalize_phone(v)
        if phone is None:
            raise ValueError("Escribe un número venezolano, por ejemplo 0412-123-4567.")
        return phone

    @field_validator("owner_email")
    @classmethod
    def _email(cls, v: str) -> str:
        v = v.strip().lower()
        if not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", v):
            raise ValueError("Escribe un correo válido.")
        return v


class TenantCreated(BaseModel):
    tenant: TenantRow
    owner_email: str
    existing_user: bool
    # Solo si el dueño es un usuario nuevo. Se muestra una vez y no se guarda en claro.
    temp_password: str | None


class TenantPatch(BaseModel):
    status: Literal["trial", "active", "suspended"] | None = None
    plan: Plan | None = None


@router.get("/tenants", response_model=list[TenantRow])
async def list_tenants(_: Superadmin, session: Session) -> list[TenantRow]:
    tenants = (await session.execute(select(Tenant).order_by(Tenant.name))).scalars().all()
    products = dict(
        (await session.execute(select(Product.tenant_id, func.count()).group_by(Product.tenant_id))).all()
    )
    orders = dict((await session.execute(select(Order.tenant_id, func.count()).group_by(Order.tenant_id))).all())
    owners: dict[object, list[str]] = {}
    for tenant_id, email in await session.execute(
        select(Membership.tenant_id, User.email)
        .join(User, Membership.user_id == User.id)
        .where(Membership.role == "owner")
        .order_by(User.email)
    ):
        owners.setdefault(tenant_id, []).append(email)
    return [_build(t, products.get(t.id, 0), orders.get(t.id, 0), owners.get(t.id, [])) for t in tenants]


@router.post("/tenants", response_model=TenantCreated, status_code=status.HTTP_201_CREATED)
async def create_tenant(
    admin: Superadmin, session: Session, data: TenantCreate, response: Response
) -> TenantCreated:
    # La respuesta puede traer una contraseña: que no quede en ninguna caché.
    response.headers["Cache-Control"] = "no-store"
    if (await session.execute(select(Tenant.id).where(Tenant.slug == data.slug))).first():
        raise HTTPException(status.HTTP_409_CONFLICT, f"Ya existe una tienda con la dirección «{data.slug}».")

    owner = (
        await session.execute(select(User).where(func.lower(User.email) == data.owner_email))
    ).scalar_one_or_none()
    if owner is not None:
        if owner.is_superadmin or not owner.is_active:
            raise HTTPException(
                status.HTTP_409_CONFLICT, "Ese correo no puede ser dueño de una tienda. Usa otro correo."
            )
        if not data.link_existing_user:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "Ese correo ya tiene cuenta en CuadreFly. Marca «Usar la cuenta existente» para hacerlo dueño "
                "también de esta tienda.",
            )

    if owner is not None and data.plan == "completo":
        await _check_branches(session, [owner.id])

    tenant = Tenant(
        slug=data.slug,
        name=data.name,
        brand_color=data.brand_color,
        cuisine=data.cuisine,
        city=data.city,
        whatsapp=data.whatsapp,
        plan=data.plan,
        status="trial",
        payment_mode="whatsapp",
        # Sin zonas cargadas todavía: arranca solo con pick-up.
        delivery_enabled=False,
        pickup_enabled=True,
    )
    session.add(tenant)
    await session.flush()

    # Horario inicial: todos los días de 11:00 a. m. a 10:00 p. m.; el dueño lo ajusta después.
    for weekday in range(7):
        session.add(BusinessHours(tenant_id=tenant.id, weekday=weekday, opens_at=time(11), closes_at=time(22)))

    temp_password: str | None = None
    if owner is None:
        temp_password = new_temp_password()
        owner = User(email=data.owner_email, full_name=data.owner_name, password_hash="")
        set_temp_password(owner, temp_password)
        session.add(owner)
        await session.flush()
    session.add(Membership(tenant_id=tenant.id, user_id=owner.id, role="owner"))
    session.add(
        AuditEvent(
            tenant_id=tenant.id,
            actor_user_id=admin.id,
            action="tenant.created",
            data={"slug": tenant.slug, "owner_email": owner.email, "new_user": temp_password is not None},
        )
    )
    try:
        await session.commit()
    except IntegrityError:
        # Otra alta con la misma dirección o el mismo correo ganó la carrera.
        await session.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Esa dirección o ese correo se acaban de registrar. Revisa y vuelve a intentar."
        ) from None
    return TenantCreated(
        tenant=await _row(session, tenant),
        owner_email=owner.email,
        existing_user=temp_password is None,
        temp_password=temp_password,
    )


@router.patch("/tenants/{slug}", response_model=TenantRow)
async def update_tenant(admin: Superadmin, session: Session, slug: str, data: TenantPatch) -> TenantRow:
    tenant = (await session.execute(select(Tenant).where(Tenant.slug == slug.lower()))).scalar_one_or_none()
    if tenant is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Esa tienda no existe.")
    if data.plan is not None and tenant.plan != data.plan:
        if data.plan == "completo":
            owners = select(Membership.user_id).where(Membership.tenant_id == tenant.id, Membership.role == "owner")
            await _check_branches(session, list((await session.execute(owners)).scalars()))
        session.add(
            AuditEvent(
                tenant_id=tenant.id,
                actor_user_id=admin.id,
                action="tenant.plan",
                data={"from": tenant.plan, "to": data.plan},
            )
        )
        tenant.plan = data.plan
    if data.status is not None and tenant.status != data.status:
        session.add(
            AuditEvent(
                tenant_id=tenant.id,
                actor_user_id=admin.id,
                action="tenant.status",
                data={"from": tenant.status, "to": data.status},
            )
        )
        tenant.status = data.status
    await session.commit()
    return await _row(session, tenant)


async def _check_branches(session: AsyncSession, owner_ids: list[uuid.UUID]) -> None:
    """Un plan Cadena cubre hasta MAX_BRANCHES tiendas del mismo dueño."""
    most = (
        await session.execute(
            select(func.count())
            .select_from(Membership)
            .join(Tenant, Tenant.id == Membership.tenant_id)
            .where(Membership.user_id.in_(owner_ids), Membership.role == "owner", Tenant.plan == "completo")
            .group_by(Membership.user_id)
            .order_by(func.count().desc())
            .limit(1)
        )
    ).scalar()
    if (most or 0) >= MAX_BRANCHES:
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"Ese dueño ya tiene {MAX_BRANCHES} tiendas en Cadena, el máximo del plan."
        )


async def _row(session: AsyncSession, t: Tenant) -> TenantRow:
    products = (await session.execute(select(func.count()).where(Product.tenant_id == t.id))).scalar_one()
    orders = (await session.execute(select(func.count()).where(Order.tenant_id == t.id))).scalar_one()
    owners = (
        await session.execute(
            select(User.email)
            .join(Membership, Membership.user_id == User.id)
            .where(Membership.tenant_id == t.id, Membership.role == "owner")
            .order_by(User.email)
        )
    ).scalars().all()
    return _build(t, products, orders, list(owners))


def _build(t: Tenant, products: int, orders: int, owners: list[str]) -> TenantRow:
    return TenantRow(
        slug=t.slug,
        name=t.name,
        brand_color=t.brand_color,
        city=t.city,
        plan=t.plan,
        status=t.status,
        payment_mode=t.payment_mode,
        products=products,
        orders=orders,
        owners=owners,
        custom_domain=t.custom_domain,
        domain_status=t.domain_status,
    )
