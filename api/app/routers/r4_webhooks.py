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
from ..ratelimit import client_ip

# Se publica en /r4/… y también en la raíz: la guía muestra las direcciones como https://dominio/R4consulta.
router = APIRouter(tags=["r4"])


def _check_ip(request: Request) -> None:
    if settings.r4_mode == "simulator":
        return
    ip = client_ip(request)
    if ip not in settings.r4_allowed_ips:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Origen no permitido")


# Un aviso real de R4 ocupa menos de 1 KB; algo mucho más grande no viene de R4.
MAX_PAYLOAD_BYTES = 8 * 1024


def _check_size(request: Request) -> None:
    length = request.headers.get("content-length")
    if length is None or not length.isdigit() or int(length) > MAX_PAYLOAD_BYTES:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Aviso no válido")


async def ingest(
    session: AsyncSession, kind: str, payload: dict[str, Any], uuid_token: str | None, background: BackgroundTasks
) -> dict[str, bool]:
    tenant_id = await tenant_for_token(session, uuid_token)
    if tenant_id is None:
        # Sin un código de comercio válido no se guarda nada: así nadie puede llenar la base con avisos falsos.
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Comercio no reconocido")
    event = await store_event(session, kind, payload, tenant_id)
    if event is not None and kind in ("notifica", "simf"):
        background.add_task(process_event, event.id)
    # Siempre que sí: no se rechazan pagos que el comercio recibe por otras vías. Cada servicio espera su propia
    # palabra, y sin «abono» R4 devolvería el dinero al cliente (guía, sección 2.1).
    return {"abono": True} if kind == "notifica" else {"status": True}


@router.post("/R4consulta")
async def r4_consulta(
    request: Request,
    payload: dict[str, Any],
    background: BackgroundTasks,
    session: AsyncSession = Depends(get_session),
    authorization: str | None = Header(default=None),
) -> dict[str, bool]:
    _check_ip(request)
    _check_size(request)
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
    _check_size(request)
    return await ingest(session, "notifica", payload, authorization, background)


@router.post("/SIMF")
async def r4_simf(
    request: Request,
    payload: dict[str, Any],
    background: BackgroundTasks,
    session: AsyncSession = Depends(get_session),
    authorization: str | None = Header(default=None),
) -> dict[str, bool]:
    """Resultado de operaciones en espera (AC00). Hoy cierra los pagos a motorizados (r4/payouts.py)."""
    _check_ip(request)
    _check_size(request)
    return await ingest(session, "simf", payload, authorization, background)
