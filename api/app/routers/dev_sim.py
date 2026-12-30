"""Simulador de R4 para la demo y el desarrollo. Solo existe con R4_MODE=simulator.

Imita lo que haría el banco del cliente: R4 consulta, el pago entra y R4 notifica.
Usa exactamente la misma ruta de código que los avisos reales.
"""

import asyncio
import math
import random
import uuid
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import tracking
from ..config import settings
from ..crypto import decrypt
from ..db import SessionLocal, get_session
from ..hours import TZ
from ..models import Order, R4Credentials, RiderPayout, Tenant
from ..orders import normalize_cedula, normalize_phone
from ..r4 import simulator
from ..r4.adapter import cents_to_r4, phone_to_r4
from .r4_webhooks import ingest

router = APIRouter(prefix="/api/dev/r4", tags=["simulador R4"])


class SimulatedPayment(BaseModel):
    slug: str
    # Desde la pantalla de pago se manda el pedido (la cédula ya no se muestra completa);
    # desde /banco se escribe una cédula a mano.
    order_id: uuid.UUID | None = None
    cedula: str | None = Field(default=None, max_length=15)
    amount_bs_cents: int = Field(gt=0, le=10_000_000_00)
    payer_phone: str = "04145550000"
    payer_bank: str = "0102"
    # Simula un banco que no envía la cédula en la notificación (solo en la consulta previa).
    cedula_only_in_consulta: bool = True


class SimulatedResult(BaseModel):
    reference: str
    amount: str


def _require_simulator() -> None:
    if settings.r4_mode != "simulator":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No disponible")


@router.post("/pago-movil", response_model=SimulatedResult, dependencies=[Depends(_require_simulator)])
async def simulate_pago_movil(
    data: SimulatedPayment,
    background: BackgroundTasks,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> SimulatedResult:
    tenant = (await session.execute(select(Tenant).where(Tenant.slug == data.slug))).scalar_one_or_none()
    cred = (
        (await session.execute(select(R4Credentials).where(R4Credentials.tenant_id == tenant.id))).scalar_one_or_none()
        if tenant
        else None
    )
    if tenant is None or cred is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Esa tienda no tiene R4 conectado.")
    raw_cedula = data.cedula
    if data.order_id is not None:
        order = await session.get(Order, data.order_id)
        if order is None or order.tenant_id != tenant.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "No encontramos ese pedido.")
        raw_cedula = order.payer_cedula
    cedula = normalize_cedula(raw_cedula or "")
    if cedula is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Cédula inválida")

    token = decrypt(cred.uuid_token_enc)
    amount = cents_to_r4(data.amount_bs_cents)
    reference = str(random.randint(10_000_000, 99_999_999))
    payer_phone = normalize_phone(data.payer_phone) or "584145550000"

    await ingest(
        session,
        "consulta",
        {"IdCliente": cedula[1:], "Monto": amount, "TelefonoComercio": cred.commerce_phone},
        token,
        background,
    )
    notifica = {
        "IdComercio": tenant.rif,
        "TelefonoComercio": cred.commerce_phone,
        "TelefonoEmisor": phone_to_r4(payer_phone),
        "BancoEmisor": data.payer_bank.removeprefix("0"),
        "CodigoRed": "00",
        "Monto": amount,
        "Referencia": reference,
        "FechaHora": datetime.now(TZ).isoformat(),
        "Concepto": "Pago Movil",
    }
    if not data.cedula_only_in_consulta:
        notifica["IdCliente"] = cedula
    await ingest(session, "notifica", notifica, token, background)
    return SimulatedResult(reference=reference, amount=amount)


# --- Pagos a motorizados: qué contesta el banco --------------------------------------------

payouts_router = APIRouter(prefix="/api/dev/r4/payouts", tags=["simulador R4"], dependencies=[Depends(_require_simulator)])

ANSWERS = {"paid": "ACCP", "rejected": "BE01"}


class BankMode(BaseModel):
    slug: str = Field(max_length=63)
    mode: simulator.Mode


class SimulatedPayout(BaseModel):
    """Sin nombres ni datos del motorizado: esta pantalla no pide sesión."""

    id: uuid.UUID
    status: str
    amount_ves_cents: int
    reference: str | None
    can_answer: bool  # si se cortó la conexión, el banco no tiene qué contestar


class BankOut(BaseModel):
    mode: str
    payouts: list[SimulatedPayout]


async def _connected(session: AsyncSession, slug: str) -> tuple[Tenant, R4Credentials]:
    row = (
        await session.execute(
            select(Tenant, R4Credentials).join(R4Credentials, R4Credentials.tenant_id == Tenant.id).where(Tenant.slug == slug)
        )
    ).one_or_none()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Esa tienda no tiene R4 conectado.")
    return row[0], row[1]


@payouts_router.get("", response_model=BankOut)
async def simulated_payouts(slug: str, session: Annotated[AsyncSession, Depends(get_session)]) -> BankOut:
    tenant, _ = await _connected(session, slug)
    rows = await session.execute(
        select(RiderPayout)
        .where(RiderPayout.tenant_id == tenant.id, RiderPayout.sent_at.is_not(None))
        .order_by(RiderPayout.sent_at.desc())
        .limit(10)
    )
    return BankOut(
        mode=await simulator.get_mode(tenant.id),
        payouts=[
            SimulatedPayout(
                id=p.id, status=p.status, amount_ves_cents=p.amount_ves_cents or 0, reference=p.r4_reference,
                can_answer=p.status == "processing" and p.r4_operation_id is not None,
            )
            for p in rows.scalars()
        ],
    )


@payouts_router.post("/mode", status_code=status.HTTP_204_NO_CONTENT)
async def bank_mode(data: BankMode, session: Annotated[AsyncSession, Depends(get_session)]) -> None:
    tenant, _ = await _connected(session, data.slug)
    await simulator.set_mode(tenant.id, data.mode)


class BankAnswer(BaseModel):
    slug: str = Field(max_length=63)
    outcome: Literal["paid", "rejected"]


@payouts_router.post("/{payout_id}/answer", status_code=status.HTTP_204_NO_CONTENT)
async def bank_answer(
    payout_id: uuid.UUID,
    data: BankAnswer,
    background: BackgroundTasks,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> None:
    """El banco decide después: manda el aviso /SIMF por la misma ruta que usaría R4."""
    tenant, cred = await _connected(session, data.slug)
    p = await session.get(RiderPayout, payout_id)
    if p is None or p.tenant_id != tenant.id or p.r4_operation_id is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Ese pago no existe.")
    notice = await simulator.answer(p.r4_operation_id, ANSWERS[data.outcome])
    if notice is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "El banco simulado ya no recuerda ese pago.")
    await ingest(session, "simf", notice, decrypt(cred.uuid_token_enc), background)


# --- Motorizado simulado ---------------------------------------------------------------

delivery_router = APIRouter(prefix="/api/dev/delivery", tags=["simulador de delivery"])


class SimulatedRide(BaseModel):
    order_id: uuid.UUID
    seconds: int = Field(default=40, ge=2, le=180)


def _along(points: list[list[float]], steps: int) -> list[tuple[float, float, float]]:
    """Reparte la ruta en pasos iguales: (lat, lng, rumbo)."""
    lengths = [math.dist(a, b) for a, b in zip(points, points[1:], strict=False)]
    total = sum(lengths) or 1.0
    out: list[tuple[float, float, float]] = []
    for n in range(steps + 1):
        left = total * n / steps
        for (x1, y1), (x2, y2), size in zip(points, points[1:], lengths, strict=False):
            if left <= size or (x2, y2) == tuple(points[-1]):
                t = min(1.0, left / size) if size else 1.0
                heading = math.degrees(math.atan2((x2 - x1) * math.cos(math.radians(y1)), y2 - y1)) % 360
                out.append((y1 + (y2 - y1) * t, x1 + (x2 - x1) * t, heading))
                break
            left -= size
    return out


async def _ride(order_id: uuid.UUID, seconds: int) -> None:
    async with SessionLocal() as session:
        order = await session.get(Order, order_id)
        points = (order.route_polyline or {}).get("coordinates", []) if order else []
    if len(points) < 2:
        return
    for lat, lng, heading in _along(points, seconds):
        async with SessionLocal() as session:
            order = await session.get(Order, order_id)
            if order is None or order.status != "on_the_way":
                return
            tracking.place_driver(order, lat, lng, heading)
            await session.commit()
            await tracking.report_rider(order.tenant_id, f"o:{order.id}", lat, lng)
            await tracking.announce_driver(order)
        await asyncio.sleep(1)
    async with SessionLocal() as session:
        order = await session.get(Order, order_id)
        if order is not None and order.delivery_stage == "on_the_way":
            order.delivery_stage = "arriving"
            await session.commit()
            await tracking.announce(order)


@delivery_router.post("/ride", status_code=status.HTTP_202_ACCEPTED, dependencies=[Depends(_require_simulator)])
async def simulate_ride(
    data: SimulatedRide, background: BackgroundTasks, session: Annotated[AsyncSession, Depends(get_session)]
) -> dict[str, bool]:
    """Hace el reparto: sale del local si el pedido está listo, recorre la ruta con un aviso por segundo y
    termina en «afuera». Solo falta marcarlo como entregado."""
    order = await session.get(Order, data.order_id)
    if order is None or tracking.order_map(order) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Ese pedido no tiene un delivery por GPS abierto.")
    if order.status == "ready":
        tracking.set_status(order, "on_the_way")
        await session.commit()
        await tracking.announce(order)
    if order.status != "on_the_way":
        raise HTTPException(status.HTTP_409_CONFLICT, "Primero marca el pedido como listo.")
    background.add_task(_ride, order.id, data.seconds)
    return {"ok": True}
