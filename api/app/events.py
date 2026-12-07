"""Eventos en vivo por comercio, sobre Redis pub/sub.

La API (y más adelante el worker) publica; cada panel abierto escucha por WebSocket.
Si Redis falla, el pedido igual se guarda: el panel lo verá en su consulta de respaldo.
"""

import json
import logging
import uuid
from typing import Any

from redis.asyncio import Redis

from .config import settings

log = logging.getLogger(__name__)
_redis: Redis | None = None


def redis() -> Redis:
    global _redis
    if _redis is None:
        _redis = Redis.from_url(settings.redis_url, decode_responses=True)
    return _redis


def channel(tenant_id: uuid.UUID) -> str:
    return f"tenant:{tenant_id}:events"


async def publish(tenant_id: uuid.UUID, type_: str, **data: Any) -> None:
    try:
        await redis().publish(channel(tenant_id), json.dumps({"type": type_, **data}, default=str))
    except Exception:  # noqa: BLE001
        log.exception("No se pudo publicar el evento %s", type_)
