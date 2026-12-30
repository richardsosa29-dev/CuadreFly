"""Recepción de avisos de R4 y conciliación del Pago Móvil.

Flujo: el aviso se guarda tal cual en r4_events (clave única = no se duplica), se responde de
inmediato y luego se procesa: se busca un pedido pendiente del mismo comercio con la misma cédula
y el mismo monto exacto en Bs, dentro de la ventana de la tasa congelada. Si no hay, el pago queda
«sin pedido» y el cliente lo asocia pegando la referencia.
"""

import logging
import uuid
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from .. import events
from ..config import settings
from ..crypto import token_hash
from ..db import SessionLocal
from ..hours import TZ
from ..models import Order, Payment, R4Credentials, R4Event
from .adapter import PayloadError, parse_consulta, parse_notifica, sanitize
from .payouts import process_notice

log = logging.getLogger(__name__)

# Una consulta previa sirve para completar la cédula de una notificación durante estos minutos.
CONSULTA_WINDOW = timedelta(minutes=10)


async def tenant_for_token(session: AsyncSession, uuid_token: str | None) -> uuid.UUID | None:
    if not uuid_token:
        return None
    cred = (
        await session.execute(select(R4Credentials).where(R4Credentials.uuid_token_hash == token_hash(uuid_token)))
    ).scalar_one_or_none()
    return cred.tenant_id if cred else None


async def store_event(
    session: AsyncSession, kind: str, payload: dict[str, Any], tenant_id: uuid.UUID | None
) -> R4Event | None:
    """Guarda el aviso. Devuelve None si ya se había recibido (reintento de R4)."""
    if kind == "notifica":
        key = f"notifica:{tenant_id}:{payload.get('Referencia')}"
    elif kind == "simf" and payload.get("id"):
        # Una operación puede avisar más de una vez (en espera, pagada): se distingue por el código.
        payload = sanitize(payload)
        key = f"simf:{tenant_id}:{payload['id'][:50]}:{payload.get('code', '')[:20]}"
    else:
        key = f"{kind}:{tenant_id}:{payload.get('IdCliente')}:{payload.get('Monto')}:{datetime.now(TZ):%Y%m%d%H%M%S%f}"
    event = R4Event(
        tenant_id=tenant_id,
        kind=kind,
        payload=payload,
        signature_valid=tenant_id is not None,
        idempotency_key=key[:120],
    )
    session.add(event)
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        return None
    if tenant_id:
        await session.execute(
            R4Credentials.__table__.update()
            .where(R4Credentials.tenant_id == tenant_id)
            .values(last_event_at=datetime.now(TZ))
        )
        await session.commit()
    return event


async def process_event(event_id: uuid.UUID) -> None:
    """Se ejecuta después de responder a R4, con su propia sesión."""
    async with SessionLocal() as session:
        event = await session.get(R4Event, event_id)
        if event is None or event.processed_at is not None or event.tenant_id is None:
            return
        try:
            if event.kind == "notifica":
                await _process_notifica(session, event)
            elif event.kind == "simf":
                await process_notice(session, event)
            event.processed_at = datetime.now(TZ)
            await session.commit()
        except PayloadError as e:
            await session.rollback()
            event = await session.get(R4Event, event_id)
            if event:
                event.error = str(e)
                event.processed_at = datetime.now(TZ)
                await session.commit()
        except Exception:
            log.exception("Error procesando el aviso %s", event_id)
            await session.rollback()


async def _process_notifica(session: AsyncSession, event: R4Event) -> None:
    tenant_id = event.tenant_id
    assert tenant_id is not None
    n = parse_notifica(event.payload)
    now = datetime.now(TZ)

    existing = (
        await session.execute(
            select(Payment).where(
                Payment.tenant_id == tenant_id, Payment.method == "pago_movil", Payment.reference == n.reference
            )
        )
    ).scalar_one_or_none()
    if existing:
        return

    cedula = n.cedula or await _cedula_from_consulta(session, tenant_id, n.amount_bs_cents, now)
    payment = Payment(
        tenant_id=tenant_id,
        method="pago_movil",
        status="unmatched",
        amount_bs_cents=n.amount_bs_cents,
        payer_cedula=cedula,
        payer_phone=n.payer_phone,
        payer_bank=n.payer_bank,
        reference=n.reference,
        r4_event_id=event.id,
        received_at=n.paid_at or now,
    )
    session.add(payment)

    order = await _find_order(session, tenant_id, cedula, n.amount_bs_cents, now) if cedula else None
    if order:
        mark_paid(order, payment, now)
    await session.flush()
    await session.commit()

    if order:
        await events.publish(tenant_id, "order.paid", order_id=str(order.id), number=order.number)
    else:
        await events.publish(tenant_id, "payment.unmatched", payment_id=str(payment.id), reference=n.reference)


async def _cedula_from_consulta(
    session: AsyncSession, tenant_id: uuid.UUID, amount_bs_cents: int, now: datetime
) -> str | None:
    rows = (
        await session.execute(
            select(R4Event)
            .where(
                R4Event.tenant_id == tenant_id,
                R4Event.kind == "consulta",
                R4Event.received_at >= now - CONSULTA_WINDOW,
            )
            .order_by(R4Event.received_at.desc())
            .limit(20)
        )
    ).scalars()
    for ev in rows:
        try:
            c = parse_consulta(ev.payload)
        except PayloadError:
            continue
        if c.amount_bs_cents == amount_bs_cents and c.cedula:
            return c.cedula
    return None


async def _find_order(
    session: AsyncSession, tenant_id: uuid.UUID, cedula: str, amount_bs_cents: int, now: datetime
) -> Order | None:
    grace = timedelta(minutes=settings.r4_match_grace_minutes)
    return (
        await session.execute(
            select(Order)
            .where(
                Order.tenant_id == tenant_id,
                Order.status == "pending_payment",
                Order.payment_method == "pago_movil",
                # R4 consulta con la cédula sin letra: se comparan los números.
                func.substr(Order.payer_cedula, 2) == cedula[1:],
                Order.total_bs_cents == amount_bs_cents,
                Order.rate_locked_until >= now - grace,
            )
            .order_by(Order.created_at)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
    ).scalar_one_or_none()


def mark_paid(order: Order, payment: Payment, now: datetime) -> None:
    payment.order_id = order.id
    payment.status = "confirmed"
    payment.matched_at = now
    order.status = "new"  # pasa a cocina
    order.paid_at = now
