"""Cuadre de motorizados en el panel: fichas, saldos, entrega de efectivo y ajustes.

Todo movimiento de dinero es un asiento con quién lo hizo y por qué. La caja ve los saldos y recibe
efectivo; el gerente ajusta y edita fichas; registrar que ya se le pagó a alguien es solo del dueño.
"""

import json
import re
import uuid
from datetime import date, datetime, time, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import func, select

from ..crypto import decrypt, encrypt, mask
from ..hours import TZ
from ..models import AuditEvent, Order, RiderLedgerEntry, RiderProfile, User
from ..orders import format_phone, normalize_cedula, normalize_phone
from ..plans import require
from ..rates import current_rate, rate_str
from ..settlement import (
    Balance,
    CommissionKind,
    Currency,
    balances,
    cash_value,
    in_bs,
    keep_cash,
    lock_rider,
    record_delivery,
)
from ..tenancy import CASHIERS, MANAGERS, PanelTenant, TenantContext

router = APIRouter(prefix="/api/panel/{slug}/settlements", tags=["cuadre de motorizados"])

OWNERS = frozenset({"owner", "superadmin"})
NEEDS_PLAN = "El cuadre de motorizados viene con el plan Crece."
MAX_DAYS = 92
BANK_RE = re.compile(r"^01\d{2}$")

FromDay = Annotated[date | None, Query(alias="from")]
ToDay = Annotated[date | None, Query(alias="to")]


def _allow(ctx: TenantContext, roles: frozenset[str], detail: str) -> None:
    ctx.require_role(roles, detail)
    require(ctx.tenant, "cash", NEEDS_PLAN)


def _audit(ctx: TenantContext, action: str, **data: object) -> None:
    ctx.session.add(AuditEvent(tenant_id=ctx.tenant_id, actor_user_id=ctx.user_id, action=action, data=data))


def _range(start: date | None, end: date | None) -> tuple[datetime, datetime, date, date]:
    """Días completos en hora de Caracas. Sin fechas, hoy."""
    end = end or start or datetime.now(TZ).date()
    start = start or end
    if start > end:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "La fecha de inicio va antes que la final.")
    if (end - start).days >= MAX_DAYS:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"Consulta hasta {MAX_DAYS} días a la vez.")
    return (
        datetime.combine(start, time.min, TZ),
        datetime.combine(end + timedelta(days=1), time.min, TZ),
        start,
        end,
    )


# --- Fichas -----------------------------------------------------------------------------


class RiderOut(BaseModel):
    id: uuid.UUID
    name: str
    has_account: bool
    is_active: bool
    # Enmascarados: el número completo no vuelve a salir por aquí.
    cedula: str | None
    phone: str | None
    bank_code: str | None
    account: str | None
    payout_enabled: bool
    # None: usa la comisión de la tienda.
    commission_kind: CommissionKind | None
    commission_value: int


class PayoutData(BaseModel):
    """A dónde se le paga: un teléfono con su banco, o una cuenta de 20 dígitos. Se guarda cifrado."""

    method: Literal["phone", "account"] = "phone"
    cedula_rif: str = Field(max_length=15)
    phone_pagomovil: str | None = Field(default=None, max_length=20)
    bank_code: str | None = Field(default=None, max_length=4)
    account: str | None = Field(default=None, max_length=30)

    @field_validator("cedula_rif")
    @classmethod
    def _cedula(cls, v: str) -> str:
        found = normalize_cedula(v)
        if found is None:
            raise ValueError("Escribe la cédula o el RIF así: V-12345678")
        return found

    @model_validator(mode="after")
    def _where(self) -> "PayoutData":
        if self.method == "account":
            digits = re.sub(r"[\s-]", "", self.account or "")
            if not re.fullmatch(r"01\d{18}", digits):
                raise ValueError("La cuenta tiene 20 dígitos y empieza por 01")
            self.account, self.bank_code, self.phone_pagomovil = digits, digits[:4], None
            return self
        phone = normalize_phone(self.phone_pagomovil or "")
        if phone is None or phone.startswith("582"):  # un fijo no recibe pagos
            raise ValueError("Escribe un celular venezolano, por ejemplo 0412-555-1234")
        if not BANK_RE.match((self.bank_code or "").strip()):
            raise ValueError("El código del banco tiene 4 dígitos, por ejemplo 0102")
        self.phone_pagomovil, self.bank_code, self.account = phone, (self.bank_code or "").strip(), None
        return self

    def packed(self) -> str:
        return encrypt(
            json.dumps(
                {
                    "cedula": self.cedula_rif,
                    "phone": self.phone_pagomovil,
                    "bank_code": self.bank_code,
                    "account": self.account,
                }
            )
        )


class Commission(BaseModel):
    kind: CommissionKind
    value: int = Field(default=0, ge=0, le=100_00)  # centésimas de % o céntimos de $


class RiderNew(BaseModel):
    name: str = Field(min_length=2, max_length=120)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        v = " ".join(v.split())
        if len(v) < 2:
            raise ValueError("Escribe el nombre del motorizado.")
        return v


class RiderPatch(BaseModel):
    """Solo cambia lo que viene. `commission: null` vuelve a la comisión de la tienda."""

    name: str | None = Field(default=None, min_length=2, max_length=120)
    is_active: bool | None = None
    payout: PayoutData | None = None
    payout_enabled: bool | None = None
    commission: Commission | None = None


def _rider(r: RiderProfile) -> RiderOut:
    data = json.loads(decrypt(r.payout_data_enc)) if r.payout_data_enc else {}
    return RiderOut(
        id=r.id,
        name=r.name,
        has_account=r.user_id is not None,
        is_active=r.is_active,
        cedula=mask(data["cedula"], 3) if data else None,
        phone=mask(format_phone(data["phone"])) if data.get("phone") else None,
        bank_code=data.get("bank_code"),
        account=mask(data["account"]) if data.get("account") else None,
        payout_enabled=r.payout_enabled,
        commission_kind=r.commission_kind,  # type: ignore[arg-type]
        commission_value=r.commission_value,
    )


@router.get("/riders", response_model=list[RiderOut])
async def list_riders(ctx: PanelTenant) -> list[RiderOut]:
    _allow(ctx, CASHIERS, "Los motorizados los ven el dueño, el gerente y la caja.")
    rows = await ctx.session.execute(ctx.select(RiderProfile).order_by(RiderProfile.name))
    return [_rider(r) for r in rows.scalars()]


@router.post("/riders", response_model=RiderOut, status_code=status.HTTP_201_CREATED)
async def add_rider(ctx: PanelTenant, data: RiderNew) -> RiderOut:
    """Un motorizado frecuente que no tiene cuenta: recibe sus pedidos por enlace."""
    _allow(ctx, CASHIERS, "Los motorizados los agregan el dueño, el gerente o la caja.")
    r = ctx.add(RiderProfile(name=data.name))
    await ctx.session.flush()
    _audit(ctx, "rider.added", rider_id=str(r.id), name=r.name)
    await ctx.session.commit()
    return _rider(r)


@router.patch("/riders/{rider_id}", response_model=RiderOut)
async def edit_rider(ctx: PanelTenant, rider_id: uuid.UUID, data: RiderPatch) -> RiderOut:
    _allow(ctx, MANAGERS, "Los datos de pago y la comisión los cambian el dueño o el gerente.")
    r = await lock_rider(ctx.session, ctx.tenant_id, rider_id)
    sent = data.model_fields_set
    if data.name is not None:
        r.name = " ".join(data.name.split()) or r.name
    if data.is_active is not None:
        r.is_active = data.is_active
    if data.payout is not None:
        r.payout_data_enc = data.payout.packed()
        r.payout_data_changed_at = datetime.now(TZ)
    if data.payout_enabled is not None:
        r.payout_enabled = data.payout_enabled
    if r.payout_enabled and r.payout_data_enc is None:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY, "Carga primero la cédula y el teléfono o la cuenta del motorizado."
        )
    if "commission" in sent:
        r.commission_kind = data.commission.kind if data.commission else None
        r.commission_value = data.commission.value if data.commission else 0
    # Qué cambió, sin copiar los datos bancarios a la auditoría.
    _audit(ctx, "rider.updated", rider_id=str(r.id), fields=sorted(sent))
    await ctx.session.commit()
    return _rider(r)


# --- Resumen ----------------------------------------------------------------------------


class CashHeld(BaseModel):
    usd_cents: int
    bs_cents: int
    value_usd_cents: int  # todo junto, a la tasa de cada pedido


class RiderSummary(BaseModel):
    rider_id: uuid.UUID
    name: str
    is_active: bool
    payout_enabled: bool
    # Del rango pedido
    rides: int
    gross_usd_cents: int
    commission_usd_cents: int
    tips_usd_cents: int
    earned_usd_cents: int
    # De siempre: el saldo no depende de las fechas que se miren
    cash: CashHeld
    net_usd_cents: int  # + por pagar · - debe entregar
    net_bs_cents: int | None


class UnassignedOrder(BaseModel):
    """Se entregó sin decir quién la llevó: no se le ha asentado a nadie."""

    id: uuid.UUID
    number: int
    delivered_at: datetime
    gross_usd_cents: int


class SettlementsOut(BaseModel):
    from_day: date
    to_day: date
    rate: str | None
    rate_day: date | None
    riders: list[RiderSummary]
    unassigned: list[UnassignedOrder]


@router.get("", response_model=SettlementsOut)
async def summary(ctx: PanelTenant, start: FromDay = None, end: ToDay = None) -> SettlementsOut:
    _allow(ctx, CASHIERS, "El cuadre de motorizados lo ven el dueño, el gerente y la caja.")
    since, until, first, last = _range(start, end)
    in_range = (Order.tenant_id == ctx.tenant_id, Order.delivered_at >= since, Order.delivered_at < until)
    done = {
        row.rider_id: row
        for row in await ctx.session.execute(
            select(
                Order.rider_id,
                func.count().label("rides"),
                func.sum(Order.rider_gross_fee_usd_cents).label("gross"),
                func.sum(Order.rider_commission_usd_cents).label("commission"),
                func.sum(Order.rider_tip_usd_cents).label("tips"),
                func.sum(Order.rider_net_earning_usd_cents).label("earned"),
            )
            .where(*in_range, Order.rider_net_earning_usd_cents.is_not(None))
            .group_by(Order.rider_id)
        )
    }
    held = await balances(ctx.session, ctx.tenant_id)
    try:
        rate = await current_rate(ctx.session, datetime.now(TZ).date())
    except HTTPException:  # sin tasa cargada, el cuadre en $ se ve igual
        rate = None

    riders = []
    for r in (await ctx.session.execute(ctx.select(RiderProfile).order_by(RiderProfile.name))).scalars():
        d, b = done.get(r.id), held.get(r.id, Balance())
        # Quien ya no trabaja aquí solo aparece si queda algo por cuadrar.
        if not (r.is_active or d or b.net_usd_cents or any(c.cents for c in b.cash.values())):
            continue
        riders.append(
            RiderSummary(
                rider_id=r.id,
                name=r.name,
                is_active=r.is_active,
                payout_enabled=r.payout_enabled,
                rides=d.rides if d else 0,
                gross_usd_cents=d.gross if d else 0,
                commission_usd_cents=d.commission if d else 0,
                tips_usd_cents=d.tips if d else 0,
                earned_usd_cents=d.earned if d else 0,
                cash=_cash(b),
                net_usd_cents=b.net_usd_cents,
                net_bs_cents=in_bs(b.net_usd_cents, rate.rate) if rate else None,
            )
        )
    loose = await ctx.session.execute(
        ctx.select(Order)
        .where(*in_range, Order.fulfillment == "delivery", Order.rider_id.is_(None))
        .order_by(Order.delivered_at.desc())
        .limit(100)
    )
    return SettlementsOut(
        from_day=first,
        to_day=last,
        rate=rate_str(rate.rate) if rate else None,
        rate_day=rate.day if rate else None,
        riders=riders,
        unassigned=[
            UnassignedOrder(
                id=o.id,
                number=o.number,
                delivered_at=o.delivered_at,
                gross_usd_cents=o.delivery_fee_usd_cents
                if o.rider_gross_fee_usd_cents is None
                else o.rider_gross_fee_usd_cents,
            )
            for o in loose.scalars()
        ],
    )


def _cash(b: Balance) -> CashHeld:
    return CashHeld(
        usd_cents=b.cash["usd"].cents,
        bs_cents=b.cash["bs"].cents,
        value_usd_cents=sum(c.value_usd_cents for c in b.cash.values()),
    )


# --- Libro ------------------------------------------------------------------------------


class EntryOut(BaseModel):
    id: uuid.UUID
    created_at: datetime
    kind: str
    category: str | None
    order_number: int | None
    amount_usd_cents: int
    cash_currency: Currency | None
    cash_cents: int
    reason: str | None
    by: str | None  # quién lo registró; None: automático al entregar


@router.get("/riders/{rider_id}/entries", response_model=list[EntryOut])
async def entries(ctx: PanelTenant, rider_id: uuid.UUID, start: FromDay = None, end: ToDay = None) -> list[EntryOut]:
    _allow(ctx, CASHIERS, "El cuadre de motorizados lo ven el dueño, el gerente y la caja.")
    await ctx.get_or_404(RiderProfile, rider_id, "Ese motorizado no existe.")
    since, until, _, _ = _range(start, end)
    e = RiderLedgerEntry
    rows = await ctx.session.execute(
        select(e, Order.number, User.full_name)
        .outerjoin(Order, Order.id == e.order_id)
        .outerjoin(User, User.id == e.created_by)
        .where(e.tenant_id == ctx.tenant_id, e.rider_id == rider_id, e.created_at >= since, e.created_at < until)
        .order_by(e.created_at.desc(), e.kind)
        .limit(1000)
    )
    return [
        EntryOut(
            id=x.id,
            created_at=x.created_at,
            kind=x.kind,
            category=x.category,
            order_number=number,
            amount_usd_cents=x.amount_usd_cents,
            cash_currency=x.cash_currency,  # type: ignore[arg-type]
            cash_cents=x.cash_cents,
            reason=x.reason,
            by=name,
        )
        for x, number, name in rows
    ]


# --- Movimientos ------------------------------------------------------------------------


class BalanceOut(BaseModel):
    rider_id: uuid.UUID
    net_usd_cents: int
    cash: CashHeld


async def _balance(ctx: TenantContext, rider_id: uuid.UUID) -> Balance:
    return (await balances(ctx.session, ctx.tenant_id, rider_id)).get(rider_id, Balance())


async def _balance_out(ctx: TenantContext, rider_id: uuid.UUID) -> BalanceOut:
    b = await _balance(ctx, rider_id)
    return BalanceOut(rider_id=rider_id, net_usd_cents=b.net_usd_cents, cash=_cash(b))


async def _repeated(ctx: TenantContext, rider_id: uuid.UUID, request_id: uuid.UUID) -> bool:
    """El mismo envío otra vez (doble clic, reintento). Se mira con la ficha ya bloqueada."""
    found = (
        await ctx.session.execute(
            ctx.select(RiderLedgerEntry).where(RiderLedgerEntry.request_id == request_id)
        )
    ).scalar_one_or_none()
    if found is not None and found.rider_id != rider_id:
        raise HTTPException(status.HTTP_409_CONFLICT, "Ese movimiento ya se registró para otro motorizado.")
    return found is not None


class HandoverIn(BaseModel):
    request_id: uuid.UUID
    currency: Currency
    amount_cents: int = Field(ge=0, le=10_000_000_000)
    # Lo que no entrega se lo queda como pago de sus carreras.
    keep_rest: bool = False
    note: str | None = Field(default=None, max_length=300)


@router.post("/riders/{rider_id}/cash", response_model=BalanceOut)
async def receive_cash(ctx: PanelTenant, rider_id: uuid.UUID, data: HandoverIn) -> BalanceOut:
    """El motorizado entrega en caja el efectivo que cobró, en la misma moneda."""
    _allow(ctx, CASHIERS, "El efectivo lo reciben el dueño, el gerente o la caja.")
    rider = await lock_rider(ctx.session, ctx.tenant_id, rider_id)
    if await _repeated(ctx, rider_id, data.request_id):
        return await _balance_out(ctx, rider_id)
    b = await _balance(ctx, rider_id)
    held = b.cash[data.currency]
    if data.amount_cents > held.cents:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Es más de lo que tiene por entregar en esa moneda. Si sobra dinero, regístralo como un ajuste.",
        )
    if data.amount_cents == 0 and not (data.keep_rest and any(c.cents for c in b.cash.values())):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Escribe cuánto efectivo entrega.")

    new: list[RiderLedgerEntry] = []
    note = (data.note or "").strip() or None
    if data.amount_cents:
        value = cash_value(held, data.amount_cents)
        new.append(
            RiderLedgerEntry(
                tenant_id=ctx.tenant_id,
                rider_id=rider.id,
                kind="cash_handover",
                amount_usd_cents=value,
                cash_currency=data.currency,
                cash_cents=-data.amount_cents,
                cash_value_usd_cents=-value,
                reason=note,
                created_by=ctx.user_id,
            )
        )
        held.cents -= data.amount_cents
        held.value_usd_cents -= value
        b.net_usd_cents += value
    if data.keep_rest:
        if b.net_usd_cents < 0:
            raise HTTPException(
                status.HTTP_409_CONFLICT, "No puede quedarse con el resto: es más de lo que ha ganado con sus carreras."
            )
        new += keep_cash(rider, b, ctx.user_id, note or "Se queda con el resto como pago de sus carreras")
    new[0].request_id = data.request_id
    ctx.session.add_all(new)
    _audit(
        ctx, "rider.cash_received",
        rider_id=str(rider.id), currency=data.currency, amount_cents=data.amount_cents, keep_rest=data.keep_rest,
    )  # fmt: skip
    await ctx.session.commit()
    return await _balance_out(ctx, rider_id)


# Hacia dónde mueve el saldo cada ajuste. None: hacia cualquiera de los dos lados.
CATEGORIES: dict[str, int | None] = {
    "rain_bonus": 1,
    "goal_bonus": 1,
    "fuel_advance": -1,
    "manual_payout": -1,  # la tienda ya le pagó por fuera (efectivo, transferencia)
    "other": None,
}


class AdjustmentIn(BaseModel):
    request_id: uuid.UUID
    category: Literal["rain_bonus", "goal_bonus", "fuel_advance", "manual_payout", "other"]
    amount_usd_cents: int = Field(ge=-1_000_00, le=1_000_00)
    reason: str = Field(max_length=300)

    @field_validator("reason")
    @classmethod
    def _reason(cls, v: str) -> str:
        if len(v.strip()) < 3:
            raise ValueError("Escribe el motivo del ajuste.")
        return v.strip()


@router.post("/riders/{rider_id}/adjustments", response_model=BalanceOut, status_code=status.HTTP_201_CREATED)
async def adjust(ctx: PanelTenant, rider_id: uuid.UUID, data: AdjustmentIn) -> BalanceOut:
    _allow(ctx, MANAGERS, "Los ajustes los hacen el dueño o el gerente.")
    if data.category == "manual_payout":
        ctx.require_role(OWNERS, "Solo el dueño registra pagos a motorizados.")
    way = CATEGORIES[data.category]
    if data.amount_usd_cents == 0 or (way is not None and data.amount_usd_cents * way < 0):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Los bonos suman al saldo; los adelantos y los pagos lo restan. Revisa el monto.",
        )
    rider = await lock_rider(ctx.session, ctx.tenant_id, rider_id)
    if await _repeated(ctx, rider_id, data.request_id):
        return await _balance_out(ctx, rider_id)
    if data.category == "manual_payout":
        b = await _balance(ctx, rider_id)
        if -data.amount_usd_cents > b.net_usd_cents:
            raise HTTPException(status.HTTP_409_CONFLICT, "El pago es mayor que lo que la tienda le debe.")
    ctx.add(
        RiderLedgerEntry(
            rider_id=rider.id,
            kind="adjustment",
            category=data.category,
            amount_usd_cents=data.amount_usd_cents,
            reason=data.reason,
            created_by=ctx.user_id,
            request_id=data.request_id,
        )
    )
    _audit(
        ctx, "rider.adjusted",
        rider_id=str(rider.id), category=data.category, amount_usd_cents=data.amount_usd_cents, reason=data.reason,
    )  # fmt: skip
    await ctx.session.commit()
    return await _balance_out(ctx, rider_id)


class WhoDelivered(BaseModel):
    rider_id: uuid.UUID


@router.post("/orders/{order_id}/rider", response_model=BalanceOut)
async def who_delivered(ctx: PanelTenant, order_id: uuid.UUID, data: WhoDelivered) -> BalanceOut:
    """Un pedido ya entregado sin motorizado identificado: aquí se dice quién fue y se le asienta."""
    _allow(ctx, CASHIERS, "El motorizado lo asignan el dueño, el gerente o la caja.")
    order = await ctx.get_or_404(Order, order_id, "Ese pedido no existe.")
    await ctx.session.refresh(order, with_for_update=True)
    # Los entregados antes de que existiera el cuadre no tienen hora de entrega y no se liquidan.
    if order.status != "delivered" or order.fulfillment != "delivery" or order.delivered_at is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "Ese pedido no es un delivery entregado por cuadrar.")
    if order.rider_id is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "Ese pedido ya está en la cuenta de un motorizado.")
    rider = await ctx.get_or_404(RiderProfile, data.rider_id, "Ese motorizado no existe.")
    order.rider_id, order.rider_user_id = rider.id, rider.user_id
    await record_delivery(ctx.session, order)
    _audit(ctx, "order.rider_settled", order_id=str(order.id), number=order.number, rider_id=str(rider.id))
    await ctx.session.commit()
    return await _balance_out(ctx, rider.id)
