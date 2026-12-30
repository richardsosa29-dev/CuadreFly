"""Pagos a motorizados por R4.

    draft -> approved -> processing -> paid | failed | reversed

- `draft`: propuesta con los saldos a favor. No mueve nada.
- `approved`: el dueño la autorizó. En una sola transacción se congela la tasa, se descuenta el saldo y
  se amarran los asientos que cubre. Desde aquí ese dinero no se puede volver a pagar.
- `processing`: se le pidió a R4. Se marca ANTES de llamar: si la app se cae a mitad, el pago queda en
  espera y se consulta; nunca se reenvía.
- `failed`: el banco lo rechazó y el saldo volvió. `reversed`: se había pagado y el dinero regresó; R4 no
  tiene un aviso para eso, así que lo marca el dueño.

El lote resume a sus pagos; si terminaron distinto queda `partial`.

Orden de bloqueo: lote -> credenciales -> fichas (por id) al autorizar; pago -> ficha -> lote al cerrar.
"""

import hashlib
import json
import logging
import uuid
from datetime import datetime, time, timedelta

from fastapi import HTTPException, status
from sqlalchemy import exists, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from .. import events
from ..config import settings
from ..crypto import decrypt
from ..db import SessionLocal
from ..hours import TZ
from ..models import (
    AuditEvent,
    ExchangeRate,
    R4Credentials,
    R4Event,
    RiderLedgerEntry,
    RiderPayout,
    RiderPayoutBatch,
    RiderPayoutEntry,
    RiderProfile,
)
from ..money import usd_to_bs_cents
from ..rates import current_rate, rate_str
from ..settlement import Balance, balances, keep_cash, lock_rider
from .adapter import PayoutResult, PayoutTo, R4Adapter, parse_payout
from .simulator import SimulatedR4

log = logging.getLogger(__name__)

# Con una tasa más vieja que esto no se paga: la fuente lleva días sin responder.
MAX_RATE_AGE = timedelta(days=5)
LIVE = ("approved", "processing", "paid")


def _conflict(detail: str) -> HTTPException:
    return HTTPException(status.HTTP_409_CONFLICT, detail)


async def credentials(session: AsyncSession, tenant_id: uuid.UUID, lock: bool = False) -> R4Credentials | None:
    stmt = select(R4Credentials).where(R4Credentials.tenant_id == tenant_id)
    return (await session.execute(stmt.with_for_update() if lock else stmt)).scalar_one_or_none()


def available(cred: R4Credentials | None) -> bool:
    """Si esta tienda puede pagar por R4 ahora mismo."""
    if cred is None or not settings.r4_payouts_on:
        return False
    # Las credenciales de la demo no sirven contra el R4 de verdad.
    return settings.r4_mode == "simulator" or cred.environment != "simulator"


def client_for(cred: R4Credentials) -> R4Adapter | SimulatedR4:
    if settings.r4_mode == "simulator":
        return SimulatedR4(cred.tenant_id)
    return R4Adapter(decrypt(cred.commerce_token_enc))


def destination(enc: str) -> PayoutTo:
    d = json.loads(decrypt(enc))
    return PayoutTo(cedula=d["cedula"], phone=d.get("phone"), bank_code=d.get("bank_code"), account=d.get("account"))


def concept(key: str) -> str:
    """Lo que se lee en el estado de cuenta: sirve para encontrar a mano un pago que quedó sin respuesta."""
    return f"MOTO {key[2:10].upper()}"


async def payout_rate(session: AsyncSession) -> ExchangeRate:
    today = datetime.now(TZ).date()
    rate = await current_rate(session, today)
    if today - rate.day > MAX_RATE_AGE:
        raise _conflict(f"La última tasa BCV es del {rate.day:%d/%m/%Y}. Actualízala antes de pagar.")
    return rate


# --- Borrador ---------------------------------------------------------------------------


def why_not(rider: RiderProfile, balance: Balance) -> str | None:
    if balance.net_usd_cents <= 0:
        return "No tiene saldo a favor."
    if not rider.payout_enabled or rider.payout_data_enc is None:
        return "Falta cargar sus datos de pago o activarlos."
    return None


async def fill_draft(session: AsyncSession, batch: RiderPayoutBatch, riders: list[RiderProfile]) -> dict[uuid.UUID, str]:
    """Un pago por cada motorizado con saldo a favor. Devuelve por qué quedó fuera cada uno de los demás."""
    owed = await balances(session, batch.tenant_id)
    skipped: dict[uuid.UUID, str] = {}
    for r in riders:
        b = owed.get(r.id, Balance())
        if reason := why_not(r, b):
            skipped[r.id] = reason
            continue
        session.add(
            RiderPayout(
                tenant_id=batch.tenant_id,
                batch_id=batch.id,
                rider_id=r.id,
                status="draft",
                amount_usd_cents=b.net_usd_cents,
                destination_enc=r.payout_data_enc,
            )
        )
    await session.flush()
    return skipped


async def payouts_of(session: AsyncSession, batch_id: uuid.UUID) -> list[RiderPayout]:
    stmt = select(RiderPayout).where(RiderPayout.batch_id == batch_id).order_by(RiderPayout.rider_id)
    return list((await session.execute(stmt)).scalars())


# --- Autorización -----------------------------------------------------------------------


async def approve(session: AsyncSession, batch: RiderPayoutBatch, user_id: uuid.UUID, rate_seen: str) -> None:
    """Autoriza exactamente lo que el dueño vio. Si algo cambió, corrige el borrador y pide mirarlo otra vez."""
    await session.refresh(batch, with_for_update=True)
    if batch.status != "draft":
        raise _conflict("Este pago ya se autorizó.")
    cred = await credentials(session, batch.tenant_id, lock=True)  # también pone en fila el límite diario
    if not available(cred):
        raise _conflict("Los pagos por R4 no están activados para esta tienda.")
    rate = await payout_rate(session)
    if rate_str(rate.rate) != rate_seen:
        raise _conflict("La tasa BCV cambió mientras revisabas. Mira los montos nuevos y autoriza otra vez.")

    ready: list[tuple[RiderPayout, RiderProfile, Balance]] = []
    changed = False
    for p in await payouts_of(session, batch.id):
        rider = await lock_rider(session, batch.tenant_id, p.rider_id)
        balance = (await balances(session, batch.tenant_id, rider.id)).get(rider.id, Balance())
        if why_not(rider, balance):
            await session.delete(p)
            changed = True
            continue
        if p.amount_usd_cents != balance.net_usd_cents or p.destination_enc != rider.payout_data_enc:
            p.amount_usd_cents, p.destination_enc = balance.net_usd_cents, rider.payout_data_enc
            changed = True
        ready.append((p, rider, balance))
    if changed:
        await session.commit()
        raise _conflict("Cambió un saldo o los datos de pago mientras revisabas. Mira los montos nuevos y autoriza otra vez.")
    if not ready:
        raise _conflict("No queda nada que pagar en este lote.")
    await _check_limits(session, batch.tenant_id, [p.amount_usd_cents for p, _, _ in ready])

    now = datetime.now(TZ)
    for p, rider, balance in ready:
        await _reserve(session, p, rider, balance, user_id)
        p.amount_ves_cents = usd_to_bs_cents(p.amount_usd_cents, rate.rate)
        p.status = "approved"
    batch.status = "approved"
    batch.exchange_rate_bcv, batch.rate_day = rate.rate, rate.day
    batch.approved_by, batch.approved_at = user_id, now


async def _check_limits(session: AsyncSession, tenant_id: uuid.UUID, amounts: list[int]) -> None:
    top = settings.r4_payout_max_usd
    if max(amounts) > top * 100:
        raise _conflict(f"Hay un pago mayor que el máximo permitido por motorizado (${top}).")
    start = datetime.combine(datetime.now(TZ).date(), time.min, TZ)
    used = (
        await session.execute(
            select(func.coalesce(func.sum(RiderPayout.amount_usd_cents), 0))
            .join(RiderPayoutBatch, RiderPayoutBatch.id == RiderPayout.batch_id)
            .where(
                RiderPayout.tenant_id == tenant_id,
                RiderPayout.status.in_(LIVE),
                RiderPayoutBatch.approved_at >= start,
            )
        )
    ).scalar_one()
    day = settings.r4_payouts_max_usd_per_day
    if used + sum(amounts) > day * 100:
        raise _conflict(f"Con este lote se pasa el máximo de pagos por día (${day}).")


async def _reserve(
    session: AsyncSession, p: RiderPayout, rider: RiderProfile, balance: Balance, user_id: uuid.UUID
) -> None:
    """Descuenta el saldo y amarra los asientos que lo forman. La ficha ya está bloqueada."""
    e = RiderLedgerEntry
    taken = exists().where(RiderPayoutEntry.entry_id == e.id, RiderPayoutEntry.released_at.is_(None))
    open_ = list((await session.execute(select(e).where(e.rider_id == rider.id, ~taken).order_by(e.id))).scalars())
    if sum(x.amount_usd_cents for x in open_) != p.amount_usd_cents:
        # No debería pasar nunca: antes que pagar un monto que no cuadra, no se paga.
        log.error("El saldo del motorizado %s no coincide con sus asientos abiertos", rider.id)
        raise _conflict("Las cuentas de un motorizado no cuadran. No se pagó nada; avísale a soporte.")
    p.idempotency_key = "rp" + hashlib.sha256("|".join([str(rider.id), *(str(x.id) for x in open_)]).encode()).hexdigest()[:30]
    # Lo que lleva encima ya está restado del saldo: al pagarle la diferencia, se lo queda.
    new = keep_cash(rider, balance, user_id, "Se queda con el efectivo: se le pagó la diferencia")
    new.append(e(tenant_id=p.tenant_id, rider_id=rider.id, kind="payout", amount_usd_cents=-p.amount_usd_cents, created_by=user_id))
    for x in new:
        x.payout_id = p.id
    session.add_all(new)
    await session.flush()
    session.add_all(RiderPayoutEntry(tenant_id=p.tenant_id, payout_id=p.id, entry_id=x.id) for x in (*open_, *new))


async def _give_back(session: AsyncSession, p: RiderPayout) -> None:
    """Deja la cuenta como estaba antes del pago, con asientos nuevos."""
    await lock_rider(session, p.tenant_id, p.rider_id)
    e = RiderLedgerEntry
    kept = (await session.execute(select(e).where(e.payout_id == p.id, e.kind == "cash_kept"))).scalars().all()
    session.add(
        e(tenant_id=p.tenant_id, rider_id=p.rider_id, payout_id=p.id, kind="payout_reversal", amount_usd_cents=p.amount_usd_cents)
    )
    for x in kept:
        session.add(
            e(
                tenant_id=p.tenant_id,
                rider_id=p.rider_id,
                payout_id=p.id,
                kind="cash_returned",
                amount_usd_cents=0,
                cash_currency=x.cash_currency,
                cash_cents=-x.cash_cents,
                cash_value_usd_cents=-x.cash_value_usd_cents,
            )
        )
    await session.execute(
        update(RiderPayoutEntry)
        .where(RiderPayoutEntry.payout_id == p.id, RiderPayoutEntry.released_at.is_(None))
        .values(released_at=datetime.now(TZ))
    )


# --- Envío ------------------------------------------------------------------------------


async def send_batch(batch_id: uuid.UUID) -> None:
    """Después de responder al dueño, con sus propias sesiones. Repetirla no reenvía nada."""
    async with SessionLocal() as session:
        ids = [p.id for p in await payouts_of(session, batch_id) if p.status == "approved"]
    for pid in ids:
        try:
            await send(pid)
        except Exception:
            log.exception("Error enviando el pago %s", pid)


async def send(payout_id: uuid.UUID) -> None:
    async with SessionLocal() as session:
        # Solo quien logra pasarlo a «processing» llama al banco.
        p = (
            await session.execute(
                select(RiderPayout)
                .where(RiderPayout.id == payout_id, RiderPayout.status == "approved")
                .with_for_update(skip_locked=True)
            )
        ).scalar_one_or_none()
        cred = await credentials(session, p.tenant_id) if p else None
        if p is None or not available(cred):
            return
        assert cred is not None and p.idempotency_key and p.amount_ves_cents
        r4 = client_for(cred)
        to = destination(p.destination_enc)
        key, amount = p.idempotency_key, p.amount_ves_cents
        p.status, p.sent_at = "processing", datetime.now(TZ)
        await _sum_up(session, p.batch_id)
        await session.commit()
    try:
        result = await r4.send_payout(key=key, amount_bs_cents=amount, to=to, concept=concept(key))
    except Exception as exc:  # noqa: BLE001 - sin respuesta clara no se sabe si salió: queda en espera
        log.warning("R4 no contestó el pago %s (%s)", payout_id, type(exc).__name__)
        result = PayoutResult("processing", code="SIN_RESPUESTA", message="R4 no contestó. Esperamos su aviso.")
    await _apply(payout_id, result)


async def check(payout_id: uuid.UUID) -> None:
    """Pregunta a R4 por un pago en espera."""
    async with SessionLocal() as session:
        p = await session.get(RiderPayout, payout_id)
        cred = await credentials(session, p.tenant_id) if p else None
        if p is None or p.status != "processing" or not available(cred):
            return
        assert cred is not None and p.idempotency_key
        r4, key, operation = client_for(cred), p.idempotency_key, p.r4_operation_id
    try:
        result = await r4.get_payout_status(key=key, operation_id=operation)
    except Exception as exc:  # noqa: BLE001
        log.warning("No se pudo consultar el pago %s (%s)", payout_id, type(exc).__name__)
        return
    if result.outcome != "processing":
        await _apply(payout_id, result)


# --- Resultado --------------------------------------------------------------------------


async def _apply(payout_id: uuid.UUID, result: PayoutResult) -> None:
    async with SessionLocal() as session:
        p = await lock_payout(session, payout_id)
        await settle(session, p, result)
        if p.status == "processing" and p.r4_operation_id:
            # El aviso pudo llegar antes que la respuesta, cuando aún no se sabía el uuid.
            early = await session.execute(
                select(R4Event.payload).where(
                    R4Event.tenant_id == p.tenant_id,
                    R4Event.kind == "simf",
                    R4Event.payload["id"].astext == p.r4_operation_id,
                )
            )
            for payload in early.scalars():
                await settle(session, p, parse_payout(payload))
        # Un rechazo sin identificador que llegó en ese mismo rato pudo ser de este: se pregunta.
        maybe_rejected = p.status == "processing" and p.r4_operation_id and (
            await session.execute(
                select(R4Event.id)
                .where(
                    R4Event.tenant_id == p.tenant_id,
                    R4Event.kind == "simf",
                    R4Event.received_at >= p.sent_at,
                    R4Event.payload["id"].astext.is_(None),
                )
                .limit(1)
            )
        ).first()
        await session.commit()
        await announce(p)
    if maybe_rejected:
        await check(payout_id)


async def lock_payout(session: AsyncSession, payout_id: uuid.UUID) -> RiderPayout:
    stmt = select(RiderPayout).where(RiderPayout.id == payout_id).with_for_update()
    return (await session.execute(stmt.execution_options(populate_existing=True))).scalar_one()


async def announce(p: RiderPayout) -> None:
    await events.publish(p.tenant_id, "payout.updated", payout_id=str(p.id), batch_id=str(p.batch_id), status=p.status)


async def settle(session: AsyncSession, p: RiderPayout, result: PayoutResult) -> None:
    """Aplica lo que dijo el banco. El pago ya está bloqueado; repetir el mismo aviso no cambia nada."""
    now = datetime.now(TZ)
    if p.status == "processing":
        p.bank_response_code = result.code
        p.bank_message = result.message
        p.raw_response = result.raw or None
        p.r4_operation_id = result.operation_id or p.r4_operation_id
        p.r4_reference = result.reference or p.r4_reference
        if result.outcome == "paid":
            p.status, p.closed_at = "paid", now
        elif result.outcome in ("failed", "returned"):
            p.status, p.closed_at = "failed", now
            await _give_back(session, p)
    elif p.status == "paid" and result.outcome == "returned":
        p.status, p.closed_at = "reversed", now
        p.bank_response_code, p.bank_message, p.raw_response = result.code, result.message, result.raw or None
        await _give_back(session, p)
    elif (p.status == "paid" and result.outcome == "failed") or (
        p.status in ("failed", "reversed") and result.outcome == "paid"
    ):
        # El banco se contradice: no se mueve el saldo solo, lo revisa una persona.
        _contradiction(session, p, result)
    await session.flush()
    await _sum_up(session, p.batch_id)


def _contradiction(session: AsyncSession, p: RiderPayout, result: PayoutResult) -> None:
    if p.review_note:
        return
    p.review_note = (
        "R4 avisó que este pago SÍ salió, pero el saldo ya se había devuelto. Revisa el banco y regístralo como pago manual."
        if result.outcome == "paid"
        else "R4 avisó un rechazo de un pago que ya estaba confirmado. Revisa el banco."
    )
    session.add(
        AuditEvent(
            tenant_id=p.tenant_id,
            action="rider.payout_contradiction",
            data={"payout_id": str(p.id), "status": p.status, "notice": result.outcome, "code": result.code},
        )
    )


async def _sum_up(session: AsyncSession, batch_id: uuid.UUID) -> None:
    batch = (
        await session.execute(
            select(RiderPayoutBatch)
            .where(RiderPayoutBatch.id == batch_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one()
    rows = await session.execute(select(RiderPayout.status).where(RiderPayout.batch_id == batch_id).distinct())
    states = set(rows.scalars())
    if states & {"approved", "processing"}:
        batch.status = "processing"
    else:
        batch.status = states.pop() if len(states) == 1 else "partial"


async def process_notice(session: AsyncSession, event: R4Event) -> None:
    """/SIMF: el resultado de un pago que estaba en espera."""
    result = parse_payout(event.payload)
    if result.operation_id is None:
        # Los rechazos llegan sin decir de cuál operación son: se pregunta por las que esperan.
        await check_waiting(session, event.tenant_id)  # type: ignore[arg-type]
        return
    found = await session.execute(
        select(RiderPayout.id).where(
            RiderPayout.tenant_id == event.tenant_id, RiderPayout.r4_operation_id == result.operation_id
        )
    )
    pid = found.scalar_one_or_none()
    if pid is None:  # de otro servicio, o llegó antes que la respuesta (lo recoge _apply)
        return
    p = await lock_payout(session, pid)
    await settle(session, p, result)
    await session.commit()
    await announce(p)


async def check_waiting(session: AsyncSession, tenant_id: uuid.UUID) -> None:
    rows = await session.execute(
        select(RiderPayout.id)
        .where(RiderPayout.tenant_id == tenant_id, RiderPayout.status == "processing", RiderPayout.r4_operation_id.is_not(None))
        .order_by(RiderPayout.sent_at)
        .limit(50)
    )
    for pid in rows.scalars().all():
        await check(pid)
