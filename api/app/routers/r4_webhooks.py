"""Avisos entrantes de R4 Conecta: /R4consulta, /R4notifica y /SIMF.

En producción viven en r4.cuadrefly.app (DNS sin proxy, para ver la IP real de R4) y solo se
aceptan desde las IP de R4. Responden rápido: R4 reintenta solo 2 veces cada 5 segundos.
"""

from typing import Any

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..db import get_session
from ..r4.reconcile import process_event, store_event, tenant_for_token

router = APIRouter(prefix="/r4", tags=["r4"])


def _check_ip(request: Request) -> None:
    if settings.r4_mode == "simulator":
        return
    ip = request.client.host if request.client else ""
    if ip not in settings.r4_allowed_ips:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Origen no permitido")


async def ingest(
    session: AsyncSession, kind: str, payload: dict[str, Any], uuid_token: str | None, background: BackgroundTasks
) -> dict[str, bool]:
    tenant_id = await tenant_for_token(session, uuid_token)
    event = await store_event(session, kind, payload, tenant_id)
    if event is not None and tenant_id is not None and kind == "notifica":
        background.add_task(process_event, event.id)
    # Siempre «true»: no se rechazan pagos que el comercio recibe por otras vías.
    return {"status": True}


@router.post("/R4consulta")
async def r4_consulta(
    request: Request,
    payload: dict[str, Any],
    background: BackgroundTasks,
    session: AsyncSession = Depends(get_session),
    authorization: str | None = Header(default=None),
) -> dict[str, bool]:
    _check_ip(request)
    return await ingest(session, "consulta", payload, authorization, background)


@router.post("/R4notifica")
async def r4_notifica(
    request: Request,
    payload: dict[str, Any],
    background: BackgroundTasks,
    session: AsyncSession = Depends(get_session),
    authorization: str | None = Header(default=None),
) -> dict[str, bool]:
    _check_ip(request)
    return await ingest(session, "notifica", payload, authorization, background)


@router.post("/SIMF")
async def r4_simf(
    request: Request,
    payload: dict[str, Any],
    background: BackgroundTasks,
    session: AsyncSession = Depends(get_session),
    authorization: str | None = Header(default=None),
) -> dict[str, bool]:
    """Resultado de débitos y créditos en espera (AC00). Se guarda; se procesa cuando entre el débito inmediato."""
    _check_ip(request)
    return await ingest(session, "simf", payload, authorization, background)
