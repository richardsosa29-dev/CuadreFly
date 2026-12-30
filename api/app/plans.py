"""Qué incluye cada plan. Es la única lista: la API la aplica y el panel la consulta.

Bajar de plan no borra nada: lo que el plan ya no incluye deja de usarse y vuelve al subir. Un pedido
que quedó esperando su Pago Móvil se confirma igual, y los pagos recibidos se siguen viendo.
"""

from typing import Literal

from fastapi import HTTPException, status

from .models import DeliveryZone, Tenant
from .tenancy import TenantContext

Plan = Literal["esencial", "pro", "completo"]
Feature = Literal["online_payment", "cash", "zones", "gps"]

PLAN_NAMES: dict[str, str] = {"esencial": "Arranque", "pro": "Crece", "completo": "Cadena"}
_GROWS: frozenset[Feature] = frozenset({"online_payment", "cash", "zones", "gps"})
PLAN_FEATURES: dict[str, frozenset[Feature]] = {"esencial": frozenset(), "pro": _GROWS, "completo": _GROWS}

# Tiendas en Cadena que puede tener un mismo dueño.
MAX_BRANCHES = 5


def has(tenant: Tenant, feature: Feature) -> bool:
    return feature in PLAN_FEATURES.get(tenant.plan, frozenset())


def require(tenant: Tenant, feature: Feature, detail: str) -> None:
    if not has(tenant, feature):
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail)


async def usable_zones(ctx: TenantContext) -> list[DeliveryZone]:
    """Zonas en las que se puede pedir. Sin delivery por zonas en el plan, solo la primera activa."""
    stmt = ctx.select(DeliveryZone).where(DeliveryZone.is_active).order_by(DeliveryZone.position, DeliveryZone.id)
    if not has(ctx.tenant, "zones"):
        stmt = stmt.limit(1)
    return list((await ctx.session.execute(stmt)).scalars())
