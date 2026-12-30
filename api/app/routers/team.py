"""Equipo de una tienda: el dueño (o el gerente) da acceso al panel a su personal.

Reglas:
- Dueño y superadmin asignan cualquier puesto; el gerente solo caja, cocina y motorizado, y solo toca a esos.
- El motorizado no entra al panel: solo ve sus entregas en /moto. Viene con el plan Crece.
- Nadie cambia su propio puesto ni se quita a sí mismo, y la tienda nunca se queda sin dueño.
- Un correo que ya tiene cuenta solo se vincula: conserva su contraseña.
- La contraseña solo se restablece si la cuenta es exclusiva de esta tienda; así un dueño no puede
  tomar la cuenta de alguien que también trabaja en otro comercio.
- Las contraseñas temporales se muestran una vez y no se guardan en claro.
"""

import re
import uuid
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, HTTPException, Response, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import joinedload

from ..models import AuditEvent, Membership, Order, User
from ..plans import has
from ..security import revoke_user_sessions, set_temp_password, temp_password
from ..settlement import ensure_rider
from ..tenancy import MANAGERS, RIDER, PanelTenant, TenantContext
from ..tracking import RIDER_OPEN
from .rider import NEEDS_PLAN

router = APIRouter(prefix="/api/panel/{slug}/team", tags=["equipo"])

Role = Literal["owner", "manager", "cashier", "kitchen", "rider"]
# Qué puestos puede dar (y a quién puede tocar) cada puesto.
ASSIGNABLE: dict[str, set[str]] = {
    "superadmin": {"owner", "manager", "cashier", "kitchen", "rider"},
    "owner": {"owner", "manager", "cashier", "kitchen", "rider"},
    "manager": {"cashier", "kitchen", "rider"},
}
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class Member(BaseModel):
    id: uuid.UUID  # id de la membresía
    full_name: str
    email: str
    role: str
    is_you: bool
    pending_first_login: bool  # todavía no cambió la contraseña temporal
    other_stores: bool  # la cuenta también trabaja en otro comercio
    can_edit: bool
    can_reset_password: bool
    added_at: datetime


class TeamOut(BaseModel):
    members: list[Member]
    assignable_roles: list[str]


class MemberIn(BaseModel):
    email: str = Field(max_length=254)
    full_name: str = Field(min_length=2, max_length=120)
    role: Role

    @field_validator("email")
    @classmethod
    def _email(cls, v: str) -> str:
        v = v.strip().lower()
        if not EMAIL_RE.match(v):
            raise ValueError("Escribe un correo válido.")
        return v

    @field_validator("full_name")
    @classmethod
    def _name(cls, v: str) -> str:
        if len(v.strip()) < 2:
            raise ValueError("Escribe al menos 2 letras.")
        return v.strip()


class MemberAdded(BaseModel):
    member: Member
    existing_user: bool
    temp_password: str | None


class RolePatch(BaseModel):
    role: Role


class PasswordReset(BaseModel):
    temp_password: str


def _assignable(ctx: TenantContext) -> set[str]:
    ctx.require_role(MANAGERS, "Solo el dueño o el gerente manejan el equipo.")
    return ASSIGNABLE.get(ctx.role or "", set())


def _in_plan(ctx: TenantContext, role: str) -> bool:
    return role != RIDER or has(ctx.tenant, "gps")


def _check_plan(ctx: TenantContext, role: str) -> None:
    if not _in_plan(ctx, role):
        raise HTTPException(status.HTTP_403_FORBIDDEN, NEEDS_PLAN)


async def _release_orders(ctx: TenantContext, user_id: uuid.UUID) -> None:
    """Quien deja de ser motorizado suelta sus entregas abiertas, para que la caja las reasigne."""
    await ctx.session.execute(
        update(Order)
        .where(Order.tenant_id == ctx.tenant_id, Order.rider_user_id == user_id, Order.status.in_(RIDER_OPEN))
        .values(rider_user_id=None, rider_id=None, driver_lat=None, driver_lng=None, driver_heading=None, driver_updated_at=None)
    )


async def _other_store_users(ctx: TenantContext, user_ids: list[uuid.UUID]) -> set[uuid.UUID]:
    if not user_ids:
        return set()
    rows = await ctx.session.execute(
        select(Membership.user_id).where(Membership.user_id.in_(user_ids), Membership.tenant_id != ctx.tenant_id)
    )
    return set(rows.scalars().all())


def _to_member(ctx: TenantContext, m: Membership, allowed: set[str], elsewhere: bool) -> Member:
    is_you = m.user_id == ctx.user_id
    can_edit = not is_you and m.role in allowed
    return Member(
        id=m.id,
        full_name=m.user.full_name,
        email=m.user.email,
        role=m.role,
        is_you=is_you,
        pending_first_login=m.user.must_change_password,
        other_stores=elsewhere,
        can_edit=can_edit,
        can_reset_password=can_edit and not elsewhere and not m.user.is_superadmin,
        added_at=m.created_at,
    )


async def _member_or_404(ctx: TenantContext, member_id: uuid.UUID) -> Membership:
    m = (
        await ctx.session.execute(
            ctx.select(Membership).where(Membership.id == member_id).options(joinedload(Membership.user))
        )
    ).scalar_one_or_none()
    if m is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Esa persona no está en el equipo.")
    return m


def _check_can_touch(ctx: TenantContext, m: Membership, allowed: set[str]) -> None:
    if m.user_id == ctx.user_id:
        raise HTTPException(status.HTTP_409_CONFLICT, "No puedes cambiar tu propio acceso.")
    if m.role not in allowed:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Tu puesto no puede cambiar el acceso de esta persona.")


async def _owners(ctx: TenantContext) -> int:
    return (
        await ctx.session.execute(
            select(func.count()).where(Membership.tenant_id == ctx.tenant_id, Membership.role == "owner")
        )
    ).scalar_one()


def _audit(ctx: TenantContext, action: str, data: dict) -> None:
    ctx.session.add(AuditEvent(tenant_id=ctx.tenant_id, actor_user_id=ctx.user_id, action=action, data=data))


@router.get("", response_model=TeamOut)
async def list_team(ctx: PanelTenant) -> TeamOut:
    allowed = _assignable(ctx)
    members = (
        (await ctx.session.execute(ctx.select(Membership).options(joinedload(Membership.user)).order_by(Membership.created_at)))
        .scalars()
        .all()
    )
    elsewhere = await _other_store_users(ctx, [m.user_id for m in members])
    order = {"owner": 0, "manager": 1, "cashier": 2, "kitchen": 3, "rider": 4}
    out = [_to_member(ctx, m, allowed, m.user_id in elsewhere) for m in members]
    out.sort(key=lambda x: (order.get(x.role, 9), x.full_name.lower()))
    return TeamOut(members=out, assignable_roles=[r for r in order if r in allowed and _in_plan(ctx, r)])


@router.post("", response_model=MemberAdded, status_code=status.HTTP_201_CREATED)
async def add_member(ctx: PanelTenant, data: MemberIn, response: Response) -> MemberAdded:
    response.headers["Cache-Control"] = "no-store"  # puede traer una contraseña
    allowed = _assignable(ctx)
    if data.role not in allowed:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Tu puesto no puede dar ese acceso.")
    _check_plan(ctx, data.role)

    user = (await ctx.session.execute(select(User).where(func.lower(User.email) == data.email))).scalar_one_or_none()
    password: str | None = None
    if user is not None:
        if user.is_superadmin or not user.is_active:
            raise HTTPException(status.HTTP_409_CONFLICT, "Ese correo no se puede agregar. Usa otro correo.")
        exists = (
            await ctx.session.execute(
                select(Membership.id).where(Membership.user_id == user.id, Membership.tenant_id == ctx.tenant_id)
            )
        ).first()
        if exists:
            raise HTTPException(status.HTTP_409_CONFLICT, "Esa persona ya está en el equipo.")
    else:
        password = temp_password()
        user = User(email=data.email, full_name=data.full_name, password_hash="")
        set_temp_password(user, password)
        ctx.session.add(user)
        await ctx.session.flush()

    m = ctx.add(Membership(user_id=user.id, role=data.role))
    if data.role == RIDER:
        await ensure_rider(ctx.session, ctx.tenant_id, user)
    _audit(ctx, "team.added", {"email": user.email, "role": data.role, "new_user": password is not None})
    try:
        await ctx.session.commit()
    except IntegrityError:
        await ctx.session.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "Ese correo se acaba de registrar. Vuelve a intentar.") from None
    m = await _member_or_404(ctx, m.id)
    elsewhere = bool(await _other_store_users(ctx, [user.id]))
    return MemberAdded(
        member=_to_member(ctx, m, allowed, elsewhere), existing_user=password is None, temp_password=password
    )


@router.patch("/{member_id}", response_model=Member)
async def change_role(ctx: PanelTenant, member_id: uuid.UUID, data: RolePatch) -> Member:
    allowed = _assignable(ctx)
    m = await _member_or_404(ctx, member_id)
    _check_can_touch(ctx, m, allowed)
    if data.role not in allowed:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Tu puesto no puede dar ese acceso.")
    if m.role == "owner" and data.role != "owner" and await _owners(ctx) <= 1:
        raise HTTPException(status.HTTP_409_CONFLICT, "La tienda necesita al menos un dueño.")
    if m.role != data.role:
        _check_plan(ctx, data.role)
        if m.role == RIDER:
            await _release_orders(ctx, m.user_id)
        if data.role == RIDER:
            await ensure_rider(ctx.session, ctx.tenant_id, m.user)
        _audit(ctx, "team.role_changed", {"email": m.user.email, "from": m.role, "to": data.role})
        m.role = data.role
        await ctx.session.commit()
    elsewhere = bool(await _other_store_users(ctx, [m.user_id]))
    return _to_member(ctx, m, allowed, elsewhere)


@router.post("/{member_id}/reset-password", response_model=PasswordReset)
async def reset_password(ctx: PanelTenant, member_id: uuid.UUID, response: Response) -> PasswordReset:
    response.headers["Cache-Control"] = "no-store"
    allowed = _assignable(ctx)
    m = await _member_or_404(ctx, member_id)
    _check_can_touch(ctx, m, allowed)
    if m.user.is_superadmin or await _other_store_users(ctx, [m.user_id]):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Esta persona también trabaja en otro comercio: su contraseña solo la cambia ella o soporte de CuadreFly.",
        )
    password = temp_password()
    set_temp_password(m.user, password)
    _audit(ctx, "team.password_reset", {"email": m.user.email})
    await ctx.session.commit()
    await revoke_user_sessions(m.user_id)  # la contraseña anterior y sus sesiones dejan de servir
    return PasswordReset(temp_password=password)


@router.delete("/{member_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_member(ctx: PanelTenant, member_id: uuid.UUID) -> Response:
    allowed = _assignable(ctx)
    m = await _member_or_404(ctx, member_id)
    _check_can_touch(ctx, m, allowed)
    if m.role == "owner" and await _owners(ctx) <= 1:
        raise HTTPException(status.HTTP_409_CONFLICT, "La tienda necesita al menos un dueño.")
    _audit(ctx, "team.removed", {"email": m.user.email, "role": m.role})
    user_id = m.user_id
    await _release_orders(ctx, user_id)
    await ctx.session.delete(m)
    await ctx.session.commit()
    # Su acceso a esta tienda ya se perdió con la membresía; si no le queda ninguna, se cierran sus sesiones.
    if not await _other_store_users(ctx, [user_id]):
        await revoke_user_sessions(user_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
