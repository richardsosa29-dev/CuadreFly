"""Dispersión a motorizados desde el panel. El gerente prepara; solo el dueño autoriza, con su contraseña.

El motor y sus reglas están en r4/payouts.py.
"""

import uuid
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, HTTPException, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import select

from .. import ratelimit
from ..config import settings
from ..crypto import mask
from ..hours import TZ
from ..models import AuditEvent, RiderPayout, RiderPayoutBatch, RiderProfile, User
from ..money import usd_to_bs_cents
from ..orders import format_phone
from ..r4 import payouts as engine
from ..r4.adapter import PayoutResult
from ..rates import rate_str
from ..security import verify_password
from ..tenancy import MANAGERS, PanelTenant, TenantContext
from .settlements import FromDay, ToDay, _allow, _range

router = APIRouter(prefix="/api/panel/{slug}/payouts", tags=["pagos a motorizados"])

# A propósito sin el superadmin: el dinero es de la tienda y CuadreFly no lo mueve.
OWNER = frozenset({"owner"})
_VIEW = "Los pagos a motorizados los ven el dueño y el gerente."
_OWNER = "Solo el dueño de la tienda autoriza pagos."
STUCK = timedelta(minutes=15)  # sin respuesta por más de esto, ya puede cerrarlo una persona
NEW_DATA = timedelta(hours=24)


# --- Qué se ve --------------------------------------------------------------------------


class Destination(BaseModel):
    cedula: str
    phone: str | None
    bank_code: str | None
    account: str | None


class PayoutOut(BaseModel):
    id: uuid.UUID
    rider_id: uuid.UUID
    rider_name: str
    status: str
    amount_usd_cents: int
    amount_ves_cents: int | None
    # Completo solo para el dueño y mientras revisa el borrador; después, enmascarado.
    destination: Destination
    data_changed_recently: bool
    r4_reference: str | None
    bank_response_code: str | None
    bank_message: str | None
    review_note: str | None
    concept: str | None  # cómo aparece en el estado de cuenta de la tienda
    can_resolve: bool
    sent_at: datetime | None
    closed_at: datetime | None


class BatchOut(BaseModel):
    id: uuid.UUID
    status: str
    created_at: datetime
    approved_at: datetime | None
    approved_by: str | None
    rate: str | None
    rate_day: date | None
    total_usd_cents: int
    total_ves_cents: int | None
    payouts: list[PayoutOut]


class PayoutsOut(BaseModel):
    available: bool  # si esta tienda puede pagar por R4 ahora
    simulated: bool
    can_approve: bool
    batches: list[BatchOut]


class Skipped(BaseModel):
    rider_id: uuid.UUID
    name: str
    reason: str


class DraftOut(BaseModel):
    batch: BatchOut
    skipped: list[Skipped]


async def _out(ctx: TenantContext, batches: list[RiderPayoutBatch]) -> list[BatchOut]:
    if not batches:
        return []
    ids = [b.id for b in batches]
    rows = (
        await ctx.session.execute(
            select(RiderPayout, RiderProfile)
            .join(RiderProfile, RiderProfile.id == RiderPayout.rider_id)
            .where(RiderPayout.tenant_id == ctx.tenant_id, RiderPayout.batch_id.in_(ids))
            .order_by(RiderProfile.name)
        )
    ).all()
    who = {b.approved_by for b in batches if b.approved_by}
    names = dict((await ctx.session.execute(select(User.id, User.full_name).where(User.id.in_(who)))).tuples().all())
    live = None
    if any(b.status == "draft" for b in batches):
        try:
            live = await engine.payout_rate(ctx.session)
        except HTTPException:  # sin tasa al día el borrador se ve en $, y no se puede autorizar
            live = None
    out = []
    for b in batches:
        draft = b.status == "draft"
        rate = (live.rate if live else None) if draft else b.exchange_rate_bcv
        mine = [_payout(ctx, p, r, rate) for p, r in rows if p.batch_id == b.id]
        ves = [p.amount_ves_cents for p in mine]
        out.append(
            BatchOut(
                id=b.id,
                status=b.status,
                created_at=b.created_at,
                approved_at=b.approved_at,
                approved_by=names.get(b.approved_by) if b.approved_by else None,
                rate=rate_str(rate) if rate is not None else None,
                rate_day=(live.day if live else None) if draft else b.rate_day,
                total_usd_cents=sum(p.amount_usd_cents for p in mine),
                total_ves_cents=None if None in ves else sum(v for v in ves if v is not None),
                payouts=mine,
            )
        )
    return out


def _payout(ctx: TenantContext, p: RiderPayout, r: RiderProfile, rate: Decimal | None) -> PayoutOut:
    to = engine.destination(p.destination_enc)
    phone = format_phone(to.phone) if to.phone else None
    full = p.status == "draft" and ctx.role in OWNER
    now = datetime.now(TZ)
    ves = p.amount_ves_cents
    if ves is None and rate is not None:
        ves = usd_to_bs_cents(p.amount_usd_cents, rate)
    return PayoutOut(
        id=p.id,
        rider_id=r.id,
        rider_name=r.name,
        status=p.status,
        amount_usd_cents=p.amount_usd_cents,
        amount_ves_cents=ves,
        destination=Destination(
            cedula=to.cedula if full else mask(to.cedula, 3),
            phone=phone if full or phone is None else mask(phone),
            bank_code=to.bank_code,
            account=to.account if full or to.account is None else mask(to.account),
        ),
        data_changed_recently=p.status == "draft"
        and r.payout_data_changed_at is not None
        and now - r.payout_data_changed_at < NEW_DATA,
        r4_reference=p.r4_reference,
        bank_response_code=p.bank_response_code,
        bank_message=p.bank_message,
        review_note=p.review_note,
        concept=engine.concept(p.idempotency_key) if p.idempotency_key else None,
        can_resolve=_stuck(p),
        sent_at=p.sent_at,
        closed_at=p.closed_at,
    )


def _stuck(p: RiderPayout) -> bool:
    return p.status == "processing" and p.sent_at is not None and datetime.now(TZ) - p.sent_at >= STUCK


async def _one(ctx: TenantContext, batch_id: uuid.UUID) -> BatchOut:
    batch = await ctx.get_or_404(RiderPayoutBatch, batch_id, "Ese lote no existe.")
    await ctx.session.refresh(batch)
    return (await _out(ctx, [batch]))[0]


@router.get("", response_model=PayoutsOut)
async def list_batches(ctx: PanelTenant, response: Response, start: FromDay = None, end: ToDay = None) -> PayoutsOut:
    """Historial. Lo que sigue abierto sale siempre, sin importar las fechas."""
    _allow(ctx, MANAGERS, _VIEW)
    response.headers["Cache-Control"] = "no-store"
    since, until, _, _ = _range(start, end)
    b = RiderPayoutBatch
    rows = await ctx.session.execute(
        ctx.select(b)
        .where(b.status.in_(("draft", "approved", "processing")) | ((b.created_at >= since) & (b.created_at < until)))
        .order_by(b.created_at.desc())
        .limit(200)
    )
    return PayoutsOut(
        available=engine.available(await engine.credentials(ctx.session, ctx.tenant_id)),
        simulated=settings.r4_mode == "simulator",
        can_approve=ctx.role in OWNER,
        batches=await _out(ctx, list(rows.scalars())),
    )


@router.get("/{batch_id}", response_model=BatchOut)
async def get_batch(ctx: PanelTenant, batch_id: uuid.UUID, response: Response) -> BatchOut:
    _allow(ctx, MANAGERS, _VIEW)
    response.headers["Cache-Control"] = "no-store"
    return await _one(ctx, batch_id)


# --- Preparar ---------------------------------------------------------------------------


class DraftIn(BaseModel):
    request_id: uuid.UUID
    # None: todos los que tienen saldo a favor.
    rider_ids: list[uuid.UUID] | None = Field(default=None, min_length=1, max_length=200)


@router.post("", response_model=DraftOut, status_code=status.HTTP_201_CREATED)
async def prepare(ctx: PanelTenant, data: DraftIn, response: Response) -> DraftOut:
    _allow(ctx, MANAGERS, "Los pagos los preparan el dueño o el gerente.")
    response.headers["Cache-Control"] = "no-store"
    s = ctx.session
    if not engine.available(await engine.credentials(s, ctx.tenant_id)):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Los pagos por R4 no están activados para esta tienda. Puedes pagar por fuera y registrarlo como pago manual.",
        )
    again = (
        await s.execute(ctx.select(RiderPayoutBatch).where(RiderPayoutBatch.request_id == data.request_id))
    ).scalar_one_or_none()
    if again is not None:
        return DraftOut(batch=await _one(ctx, again.id), skipped=[])
    stmt = ctx.select(RiderProfile).order_by(RiderProfile.name)
    if data.rider_ids is not None:
        stmt = stmt.where(RiderProfile.id.in_(data.rider_ids))
    riders = list((await s.execute(stmt)).scalars())
    if data.rider_ids is not None and len(riders) != len(set(data.rider_ids)):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Ese motorizado no existe.")
    batch = ctx.add(RiderPayoutBatch(status="draft", request_id=data.request_id, created_by=ctx.user_id))
    await s.flush()
    skipped = await engine.fill_draft(s, batch, riders)
    if len(skipped) == len(riders):
        await s.rollback()
        reasons = set(skipped.values())
        raise HTTPException(
            status.HTTP_409_CONFLICT, reasons.pop() if len(riders) == 1 and reasons else "No hay a quién pagarle todavía."
        )
    _audit(ctx, "rider.payout_prepared", batch)
    await s.commit()
    return DraftOut(
        batch=await _one(ctx, batch.id),
        # A quien no se le debe nada no hace falta nombrarlo, salvo que lo hayan pedido.
        skipped=[
            Skipped(rider_id=r.id, name=r.name, reason=skipped[r.id])
            for r in riders
            if r.id in skipped and (data.rider_ids is not None or "saldo" not in skipped[r.id])
        ],
    )


@router.delete("/{batch_id}", status_code=status.HTTP_204_NO_CONTENT)
async def discard(ctx: PanelTenant, batch_id: uuid.UUID) -> None:
    _allow(ctx, MANAGERS, "Los pagos los preparan el dueño o el gerente.")
    batch = await ctx.get_or_404(RiderPayoutBatch, batch_id, "Ese lote no existe.")
    await ctx.session.refresh(batch, with_for_update=True)
    if batch.status != "draft":
        raise HTTPException(status.HTTP_409_CONFLICT, "Este pago ya se autorizó: no se puede descartar.")
    _audit(ctx, "rider.payout_discarded", batch)
    await ctx.session.delete(batch)
    await ctx.session.commit()


# --- Autorizar --------------------------------------------------------------------------


class ApproveIn(BaseModel):
    password: str = Field(max_length=200)
    rate: str = Field(max_length=20)  # la que el dueño tiene en pantalla


async def _confirm_owner(ctx: TenantContext, password: str) -> uuid.UUID:
    """Sacar dinero pide otra vez la contraseña: una sesión abierta en la caja no alcanza."""
    _allow(ctx, OWNER, _OWNER)
    assert ctx.user_id is not None
    key = f"payout:clave:{ctx.user_id}"
    if await ratelimit.count(key, 15 * 60) > 5:  # se cuenta antes de comparar
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Demasiados intentos. Espera 15 minutos.")
    user = await ctx.session.get(User, ctx.user_id)
    if user is None or not verify_password(password, user.password_hash):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Esa no es tu contraseña.")
    await ratelimit.clear(key)
    return ctx.user_id


@router.post("/{batch_id}/approve", response_model=BatchOut)
async def approve(
    ctx: PanelTenant, batch_id: uuid.UUID, data: ApproveIn, background: BackgroundTasks, response: Response
) -> BatchOut:
    user_id = await _confirm_owner(ctx, data.password)
    response.headers["Cache-Control"] = "no-store"
    batch = await ctx.get_or_404(RiderPayoutBatch, batch_id, "Ese lote no existe.")
    await engine.approve(ctx.session, batch, user_id, data.rate)
    _audit(ctx, "rider.payout_approved", batch, rate=rate_str(batch.exchange_rate_bcv))  # type: ignore[arg-type]
    await ctx.session.commit()
    background.add_task(engine.send_batch, batch.id)
    return await _one(ctx, batch.id)


@router.post("/{batch_id}/refresh", response_model=BatchOut)
async def refresh(ctx: PanelTenant, batch_id: uuid.UUID) -> BatchOut:
    """Consulta los pagos en espera y envía los autorizados que no llegaron a salir. No repite ninguno."""
    _allow(ctx, MANAGERS, _VIEW)
    batch = await ctx.get_or_404(RiderPayoutBatch, batch_id, "Ese lote no existe.")
    if await ratelimit.count(f"payout:consulta:{batch.id}", 60) > 10:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Espera un momento antes de volver a consultar.")
    waiting = [p.id for p in await engine.payouts_of(ctx.session, batch.id) if p.status == "processing"]
    await ctx.session.commit()  # el motor usa sus propias sesiones
    for pid in waiting:
        await engine.check(pid)
    await engine.send_batch(batch_id)
    ctx.session.expire_all()
    await ctx.session.refresh(ctx.tenant)
    return await _one(ctx, batch_id)


class ResolveIn(BaseModel):
    password: str = Field(max_length=200)
    # paid / failed: qué pasó con uno sin respuesta. returned: uno ya pagado cuyo dinero regresó.
    outcome: Literal["paid", "failed", "returned"]
    reference: str | None = Field(default=None, pattern=r"^\d{4,40}$")


@router.post("/items/{payout_id}/resolve", response_model=BatchOut)
async def resolve(ctx: PanelTenant, payout_id: uuid.UUID, data: ResolveIn) -> BatchOut:
    """El dueño miró su banco y dice qué pasó con un pago sin respuesta, o que uno pagado regresó."""
    user_id = await _confirm_owner(ctx, data.password)
    await ctx.get_or_404(RiderPayout, payout_id, "Ese pago no existe.")
    if data.outcome == "paid" and not data.reference:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Escribe la referencia que aparece en tu banco.")
    p = await engine.lock_payout(ctx.session, payout_id)
    if data.outcome == "returned":
        if p.status != "paid":
            raise HTTPException(status.HTTP_409_CONFLICT, "Solo se marca como devuelto un pago que ya estaba pagado.")
    elif not _stuck(p):
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Solo se cierra a mano un pago que lleva más de 15 minutos sin respuesta."
        )
    await engine.settle(
        ctx.session, p,
        PayoutResult(data.outcome, code="MANUAL", message="Cerrado a mano por el dueño.", reference=data.reference),
    )  # fmt: skip
    ctx.session.add(
        AuditEvent(
            tenant_id=ctx.tenant_id,
            actor_user_id=user_id,
            action="rider.payout_resolved",
            data={"payout_id": str(p.id), "outcome": data.outcome, "reference": data.reference},
        )
    )
    await ctx.session.commit()
    await engine.announce(p)
    return await _one(ctx, p.batch_id)


def _audit(ctx: TenantContext, action: str, batch: RiderPayoutBatch, **data: object) -> None:
    ctx.session.add(
        AuditEvent(
            tenant_id=ctx.tenant_id, actor_user_id=ctx.user_id, action=action, data={"batch_id": str(batch.id), **data}
        )
    )
