"""Aislamiento por comercio.

Toda consulta a datos de un comercio pasa por `TenantContext`, que agrega
`WHERE tenant_id = :tenant` y valida que lo que se busca por id sea del comercio.
Un comercio que no te pertenece responde 404, no 403, para no revelar que existe.
"""

import uuid
from dataclasses import dataclass
from typing import Annotated, Any, TypeVar

from fastapi import Depends, HTTPException, Path, status
from sqlalchemy import Select, select
from sqlalchemy.ext.asyncio import AsyncSession

from .db import get_session
from .models import Membership, Tenant, User
from .security import CurrentUser

T = TypeVar("T")

STORE_NOT_FOUND = HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No encontramos esta tienda.")

# Puestos del personal (Membership.role) y qué grupos pueden qué.
#   owner / manager: todo; cashier: pedidos y pagos; kitchen: preparar pedidos y marcar agotados.
MANAGERS = frozenset({"owner", "manager", "superadmin"})
CASHIERS = MANAGERS | {"cashier"}
ALL_STAFF = CASHIERS | {"kitchen"}
# El motorizado no entra al panel: solo a sus entregas (routers/rider.py).
RIDER = "rider"


@dataclass
class TenantContext:
    tenant: Tenant
    session: AsyncSession
    role: str | None = None  # None en la tienda pública
    user_id: uuid.UUID | None = None  # quien entra al panel

    @property
    def tenant_id(self) -> uuid.UUID:
        return self.tenant.id

    @property
    def usable(self) -> bool:
        """Una tienda suspendida no usa su panel; el superadmin sí entra para revisarla."""
        return self.tenant.status != "suspended" or self.role == "superadmin"

    def select(self, model: type[T], *extra: Any) -> Select[tuple[T]]:
        return select(model, *extra).where(model.tenant_id == self.tenant.id)  # type: ignore[attr-defined]

    async def get(self, model: type[T], obj_id: uuid.UUID) -> T | None:
        obj = await self.session.get(model, obj_id)
        if obj is None or obj.tenant_id != self.tenant.id:  # type: ignore[attr-defined]
            return None
        return obj

    async def get_or_404(self, model: type[T], obj_id: uuid.UUID, detail: str = "No encontrado.") -> T:
        obj = await self.get(model, obj_id)
        if obj is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=detail)
        return obj

    def add(self, obj: T) -> T:
        obj.tenant_id = self.tenant.id  # type: ignore[attr-defined]
        self.session.add(obj)
        return obj

    def require_role(self, allowed: frozenset[str], detail: str = "Tu puesto no tiene permiso para esto.") -> None:
        """403 si el puesto de quien entra al panel no está en `allowed`."""
        if self.role not in allowed:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=detail)


async def _tenant_by_slug(session: AsyncSession, slug: str) -> Tenant | None:
    return (await session.execute(select(Tenant).where(Tenant.slug == slug.lower()))).scalar_one_or_none()


async def public_tenant(
    slug: Annotated[str, Path(max_length=63)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> TenantContext:
    tenant = await _tenant_by_slug(session, slug)
    if tenant is None or tenant.status in ("suspended", "onboarding"):
        raise STORE_NOT_FOUND
    return TenantContext(tenant=tenant, session=session)


async def panel_context(session: AsyncSession, user: User, slug: str) -> TenantContext | None:
    """El comercio, si el usuario tiene acceso a su panel; None en otro caso."""
    tenant = await _tenant_by_slug(session, slug)
    if tenant is None:
        return None
    if user.is_superadmin:
        return TenantContext(tenant=tenant, session=session, role="superadmin", user_id=user.id)
    membership = (
        await session.execute(
            select(Membership).where(Membership.user_id == user.id, Membership.tenant_id == tenant.id)
        )
    ).scalar_one_or_none()
    # Solo los puestos del panel. Un motorizado no pasa de aquí, tampoco en las rutas que se agreguen después.
    if membership is None or membership.role not in ALL_STAFF:
        return None
    return TenantContext(tenant=tenant, session=session, role=membership.role, user_id=user.id)


async def panel_tenant(
    slug: Annotated[str, Path(max_length=63)],
    user: CurrentUser,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> TenantContext:
    ctx = await panel_context(session, user, slug)
    if ctx is None:
        raise STORE_NOT_FOUND
    if not ctx.usable:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Esta tienda está suspendida. Escribe a soporte de CuadreFly para reactivarla.",
        )
    return ctx


PublicTenant = Annotated[TenantContext, Depends(public_tenant)]
PanelTenant = Annotated[TenantContext, Depends(panel_tenant)]
