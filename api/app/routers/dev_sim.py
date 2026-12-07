"""Simulador de R4 para la demo y el desarrollo. Solo existe con R4_MODE=simulator.

Imita lo que haría el banco del cliente: R4 consulta, el pago entra y R4 notifica.
Usa exactamente la misma ruta de código que los avisos reales.
"""

import random
import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..crypto import decrypt
from ..db import get_session
from ..hours import TZ
from ..models import Order, R4Credentials, Tenant
from ..orders import normalize_cedula, normalize_phone
from ..r4.adapter import cents_to_r4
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
        {"IdCliente": cedula, "Monto": amount, "TelefonoComercio": cred.commerce_phone},
        token,
        background,
    )
    notifica = {
        "IdComercio": tenant.rif,
        "TelefonoComercio": cred.commerce_phone,
        "TelefonoEmisor": payer_phone,
        "BancoEmisor": data.payer_bank,
        "Monto": amount,
        "Referencia": reference,
        "FechaHora": datetime.now(TZ).isoformat(),
        "Concepto": "Pago Movil",
    }
    if not data.cedula_only_in_consulta:
        notifica["IdCliente"] = cedula
    await ingest(session, "notifica", notifica, token, background)
    return SimulatedResult(reference=reference, amount=amount)
