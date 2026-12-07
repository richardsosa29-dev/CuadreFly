"""Panel en vivo: un WebSocket por panel abierto que reenvía los eventos del comercio.

El navegador no puede mandar cabeceras en un WebSocket, así que el token va en la URL (?token=).
"""

import asyncio
import contextlib

from fastapi import APIRouter, WebSocket, WebSocketDisconnect, status

from .. import events
from ..db import SessionLocal
from ..security import user_from_token
from ..tenancy import panel_context

router = APIRouter()

PING_SECONDS = 25


@router.websocket("/api/panel/{slug}/ws")
async def panel_ws(websocket: WebSocket, slug: str, token: str = "") -> None:
    async with SessionLocal() as session:
        user = await user_from_token(session, token)
        ctx = await panel_context(session, user, slug) if user else None
        tenant_id = ctx.tenant_id if ctx else None
    if tenant_id is None:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    await websocket.accept()
    pubsub = events.redis().pubsub()
    await pubsub.subscribe(events.channel(tenant_id))

    async def forward() -> None:
        async for message in pubsub.listen():
            if message.get("type") == "message":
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
