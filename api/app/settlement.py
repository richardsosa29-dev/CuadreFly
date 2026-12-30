"""Liquidación de motorizados: cuánto gana cada quien por entrega y qué efectivo lleva encima.

Todo sale del libro `rider_ledger_entries`, que no se edita (lo impide la base): un error se compensa
con otro asiento. Tres cuentas por motorizado:

- saldo (`amount_usd_cents`): positivo, la tienda le debe; negativo, él debe entregar;
- efectivo en mano en $ y en Bs (`cash_cents`), con lo que valía en $ a la tasa de cada pedido
  (`cash_value_usd_cents`). Los bolívares se deben en bolívares: si la tasa cambia antes de que los
  entregue, no le aparece una deuda ni una ganancia.

La ganancia parte de la tarifa real de la ruta o la zona, no de lo que pagó el cliente: un delivery
gratis lo paga la tienda, no el motorizado.
"""

import uuid
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal
from typing import Literal

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from .models import Order, RiderLedgerEntry, RiderProfile, Tenant, User
from .money import usd_to_bs_cents
from .orders import CASH_METHODS

CommissionKind = Literal["none", "percent", "fixed"]
Currency = Literal["usd", "bs"]
CURRENCIES: tuple[Currency, ...] = ("usd", "bs")


# --- Comisión ---------------------------------------------------------------------------


def commission_cents(gross_cents: int, kind: str, value: int) -> int:
    """Lo que retiene la tienda. `value`: centésimas de % (1000 = 10 %) o céntimos de $. Nunca pasa de la tarifa."""
    if kind == "percent":
        raw = (Decimal(gross_cents) * value / 10_000).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
    elif kind == "fixed":
        raw = Decimal(value)
    else:
        return 0
    return max(0, min(int(raw), gross_cents))


def commission_rule(tenant: Tenant, rider: RiderProfile) -> tuple[str, int]:
    """La propia del motorizado o, si no tiene, la de la tienda."""
    if rider.commission_kind is not None:
        return rider.commission_kind, rider.commission_value
    return tenant.rider_commission_kind, tenant.rider_commission_value


# --- Fichas -----------------------------------------------------------------------------


async def ensure_rider(session: AsyncSession, tenant_id: uuid.UUID, user: User) -> RiderProfile:
    """La ficha de alguien del equipo; se crea la primera vez."""
    await session.execute(
        insert(RiderProfile)
        .values(id=uuid.uuid4(), tenant_id=tenant_id, user_id=user.id, name=user.full_name)
        .on_conflict_do_nothing(index_elements=["tenant_id", "user_id"])
    )
    return (
        await session.execute(
            select(RiderProfile).where(RiderProfile.tenant_id == tenant_id, RiderProfile.user_id == user.id)
        )
    ).scalar_one()


# --- Asientos de una entrega ------------------------------------------------------------


async def record_delivery(session: AsyncSession, order: Order) -> None:
    """Asienta la ganancia y el efectivo de un pedido entregado. Quien llama ya tiene el pedido bloqueado.

    Sin motorizado identificado (enlace enviado a alguien sin ficha) no hay a quién asentarle: queda
    pendiente hasta que la caja diga quién fue.
    """
    if order.status != "delivered" or order.fulfillment != "delivery" or order.rider_id is None:
        return
    if order.rider_net_earning_usd_cents is not None:  # ya asentado
        return
    rider = await session.get(RiderProfile, order.rider_id)
    tenant = await session.get(Tenant, order.tenant_id)
    assert rider is not None and tenant is not None

    # Un pedido creado antes de guardar la tarifa real solo tiene la que pagó el cliente.
    if order.rider_gross_fee_usd_cents is None:
        order.rider_gross_fee_usd_cents = order.delivery_fee_usd_cents
    gross = order.rider_gross_fee_usd_cents
    order.rider_commission_usd_cents = commission_cents(gross, *commission_rule(tenant, rider))
    fare = gross - order.rider_commission_usd_cents
    order.rider_net_earning_usd_cents = fare + order.rider_tip_usd_cents

    def add(kind: str, amount: int, **extra: object) -> None:
        session.add(
            RiderLedgerEntry(
                tenant_id=order.tenant_id, rider_id=rider.id, order_id=order.id, kind=kind, amount_usd_cents=amount, **extra
            )
        )

    add("delivery_earning", fare)
    if order.rider_tip_usd_cents:
        add("tip", order.rider_tip_usd_cents)
    # Retiene el total del pedido, no el billete con que le pagaron: el vuelto ya lo dio.
    if order.payment_method in CASH_METHODS and order.paid_at is None and order.total_usd_cents > 0:
        in_usd = order.payment_method == "efectivo_usd"
        add(
            "cash_collected",
            -order.total_usd_cents,
            cash_currency="usd" if in_usd else "bs",
            cash_cents=order.total_usd_cents if in_usd else order.total_bs_cents,
            cash_value_usd_cents=order.total_usd_cents,
        )


# --- Saldos -----------------------------------------------------------------------------


@dataclass
class Cash:
    cents: int = 0  # en su moneda
    value_usd_cents: int = 0  # a la tasa de cada pedido


@dataclass
class Balance:
    net_usd_cents: int = 0
    cash: dict[str, Cash] = field(default_factory=lambda: {c: Cash() for c in CURRENCIES})


async def balances(
    session: AsyncSession, tenant_id: uuid.UUID, rider_id: uuid.UUID | None = None
) -> dict[uuid.UUID, Balance]:
    e = RiderLedgerEntry
    stmt = (
        select(
            e.rider_id,
            e.cash_currency,
            func.sum(e.amount_usd_cents),
            func.sum(e.cash_cents),
            func.sum(e.cash_value_usd_cents),
        )
        .where(e.tenant_id == tenant_id)
        .group_by(e.rider_id, e.cash_currency)
    )
    if rider_id is not None:
        stmt = stmt.where(e.rider_id == rider_id)
    out: dict[uuid.UUID, Balance] = {}
    for rid, currency, amount, cents, value in await session.execute(stmt):
        b = out.setdefault(rid, Balance())
        b.net_usd_cents += int(amount)
        if currency is not None:
            b.cash[currency] = Cash(int(cents), int(value))
    return out


async def lock_rider(session: AsyncSession, tenant_id: uuid.UUID, rider_id: uuid.UUID) -> RiderProfile:
    """Bloquea la ficha: dos personas no pueden mover su saldo a la vez."""
    rider = (
        await session.execute(
            select(RiderProfile)
            .where(RiderProfile.tenant_id == tenant_id, RiderProfile.id == rider_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if rider is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Ese motorizado no existe.")
    return rider


def cash_value(held: Cash, cents: int) -> int:
    """Cuánto de la deuda en $ cubre esta parte del efectivo. Entregarlo todo la deja exactamente en cero."""
    if cents == held.cents:
        return held.value_usd_cents
    share = Decimal(held.value_usd_cents) * cents / held.cents
    return int(share.quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def in_bs(usd_cents: int, rate: Decimal) -> int:
    """Un saldo en Bs. El redondeo es el mismo para lo que se paga y para lo que se debe."""
    return usd_to_bs_cents(usd_cents, rate) if usd_cents >= 0 else -usd_to_bs_cents(-usd_cents, rate)


def keep_cash(rider: RiderProfile, balance: Balance, user_id: uuid.UUID | None, reason: str) -> list[RiderLedgerEntry]:
    """Lo que aún lleva encima pasa a ser pago de sus carreras. El saldo no cambia: ya lo descontaba."""
    return [
        RiderLedgerEntry(
            tenant_id=rider.tenant_id,
            rider_id=rider.id,
            kind="cash_kept",
            amount_usd_cents=0,
            cash_currency=currency,
            cash_cents=-held.cents,
            cash_value_usd_cents=-held.value_usd_cents,
            reason=reason,
            created_by=user_id,
        )
        for currency, held in balance.cash.items()
        if held.cents
    ]

