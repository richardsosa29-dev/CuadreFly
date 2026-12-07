"""Contadores de intentos en Redis (ventana fija). Si Redis falla se frena en vez de dejar pasar."""

from fastapi import HTTPException, Request, status

from . import events

_DOWN = HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Estamos con un problema momentáneo. Intenta en un minuto.")


def client_ip(request: Request) -> str:
    return request.client.host if request.client else "?"


async def count(key: str, window_seconds: int) -> int:
    """Suma un intento y devuelve cuántos van en la ventana."""
    try:
        tries = await events.redis().incr(key)
        if tries == 1:
            await events.redis().expire(key, window_seconds)
        return int(tries)
    except Exception as exc:  # noqa: BLE001 - Redis caído
        raise _DOWN from exc


async def current(key: str) -> int:
    try:
        return int(await events.redis().get(key) or 0)
    except Exception as exc:  # noqa: BLE001
        raise _DOWN from exc


async def clear(key: str) -> None:
    try:
        await events.redis().delete(key)
    except Exception:  # noqa: BLE001 - no es grave si no se borra
        pass
