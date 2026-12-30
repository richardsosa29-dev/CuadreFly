"""En vivo: un WebSocket por panel abierto con los eventos del comercio, y uno por cliente con los de su pedido.

El navegador no puede mandar cabeceras en un WebSocket. Para no poner la sesión en la URL (queda en
historiales y registros), el panel pide antes un pase de un solo uso que vence en 30 segundos.
"""

import asyncio
import contextlib
import json
import secrets
import uuid
from collections import Counter
from collections.abc import Callable

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect, status
from pydantic import BaseModel
from sqlalchemy import select

from .. import events
from ..db import SessionLocal
from ..models import Order, Tenant, User
from ..tenancy import CASHIERS, PanelTenant, panel_context

router = APIRouter()

PING_SECONDS = 25
TICKET_SECONDS = 30


class TicketOut(BaseModel):
    ticket: str


@router.post("/api/panel/{slug}/live-ticket", response_model=TicketOut, tags=["panel"])
async def live_ticket(ctx: PanelTenant, slug: str) -> TicketOut:
    ticket = secrets.token_urlsafe(32)
    try:
        await events.redis().set(f"wsticket:{ticket}", f"{ctx.user_id}:{slug.lower()}", ex=TICKET_SECONDS)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "El panel en vivo no está disponible.") from exc
    return TicketOut(ticket=ticket)


async def _redeem(ticket: str, slug: str) -> uuid.UUID | None:
    if not ticket:
        return None
    try:
        value = await events.redis().getdel(f"wsticket:{ticket}")
    except Exception:  # noqa: BLE001
        return None
    if not value:
        return None
    user_id, _, ticket_slug = value.partition(":")
    if ticket_slug != slug.lower():
        return None
    try:
        return uuid.UUID(user_id)
    except ValueError:
        return None


def _visible_to(role: str | None, raw: str) -> bool:
    """Los avisos de pagos (con datos del pagador) solo llegan a quien puede ver Pagos."""
    if role in CASHIERS:
        return True
    try:
        kind = str(json.loads(raw).get("type", ""))
    except ValueError:
        return False
    return not kind.startswith("payment.")


@router.websocket("/api/panel/{slug}/ws")
async def panel_ws(websocket: WebSocket, slug: str, ticket: str = "") -> None:
    user_id = await _redeem(ticket, slug)
    tenant_id = role = None
    if user_id is not None:
        async with SessionLocal() as session:
            user = await session.get(User, user_id)
            ctx = await panel_context(session, user, slug) if user and user.is_active else None
            if ctx is not None and ctx.usable:
                tenant_id, role = ctx.tenant_id, ctx.role
    if tenant_id is None:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    await _relay(websocket, events.channel(tenant_id), lambda raw: _visible_to(role, raw))


# Páginas abiertas por pedido en este proceso: el enlace se puede compartir, pero no sin límite.
MAX_VIEWERS = 10
_viewers: Counter[uuid.UUID] = Counter()


@router.websocket("/api/public/stores/{slug}/orders/{order_id}/ws")
async def order_ws(websocket: WebSocket, slug: str, order_id: uuid.UUID) -> None:
    """Seguimiento del cliente. Solo recibe el canal de su pedido: estado y moto en camino."""
    async with SessionLocal() as session:
        stmt = select(Order.id).join(Tenant, Tenant.id == Order.tenant_id)
        stmt = stmt.where(Order.id == order_id, Tenant.slug == slug.lower(), Tenant.status != "suspended")
        found = (await session.execute(stmt)).scalar_one_or_none()
    if found is None or _viewers[order_id] >= MAX_VIEWERS:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return
    _viewers[order_id] += 1
    try:
        await _relay(websocket, events.order_channel(order_id), lambda _: True)
    finally:
        _viewers[order_id] -= 1
        if _viewers[order_id] <= 0:
            del _viewers[order_id]


async def _relay(websocket: WebSocket, channel: str, visible: Callable[[str], bool]) -> None:
    """Reenvía un canal de Redis hasta que el navegador se va."""
    await websocket.accept()
    pubsub = events.redis().pubsub()
    await pubsub.subscribe(channel)

    async def forward() -> None:
        async for message in pubsub.listen():
            if message.get("type") == "message" and visible(message["data"]):
                await websocket.send_text(message["data"])

    async def keepalive() -> None:
        # Detecta el cierre del navegador y mantiene viva la conexión a través de proxies.
        while True:
            try:
                await asyncio.wait_for(websocket.receive_text(), timeout=PING_SECONDS)
            except TimeoutError:
                await websocket.send_text('{"type":"ping"}')

    tasks = [asyncio.create_task(forward()), asyncio.create_task(keepalive())]
    try:
        await websocket.send_text('{"type":"hello"}')
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    except WebSocketDisconnect:
        pass
    finally:
        for t in tasks:
            t.cancel()
        with contextlib.suppress(Exception):
            await pubsub.unsubscribe()
            await pubsub.aclose()
