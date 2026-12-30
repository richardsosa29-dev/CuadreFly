"""Banco simulado para los pagos salientes. Solo se usa con R4_MODE=simulator.

Contesta con los mismos campos que R4 (guía v3.1). Qué contesta lo decide la pantalla /banco.
"""

import random
import uuid
from typing import Any, Literal

from .. import events
from .adapter import PayoutResult, parse_payout

# wait: «en espera» (AC00) con su uuid, y después llega el aviso.
# timeout: se corta la conexión; no hay uuid, así que solo una persona puede cerrarlo.
Mode = Literal["approve", "reject", "wait", "timeout"]
_DAY = 24 * 3600


async def set_mode(tenant_id: uuid.UUID, mode: Mode) -> None:
    await events.redis().set(f"banco:modo:{tenant_id}", mode, ex=_DAY)


async def get_mode(tenant_id: uuid.UUID) -> str:
    return await events.redis().get(f"banco:modo:{tenant_id}") or "approve"


def _reference() -> str:
    return str(random.randint(10_000_000, 99_999_999))


async def answer(operation_id: str, code: str) -> dict[str, Any] | None:
    """El banco decide una operación que tenía en espera. Devuelve el aviso /SIMF que mandaría."""
    r = events.redis()
    name = f"banco:op:{operation_id}"
    op = await r.hgetall(name)
    if not op:
        return None
    op["code"] = code
    if code != "ACCP":
        await r.hset(name, mapping=op)
        # Como en la guía: el aviso de un rechazo no dice de qué operación es.
        return {"code": code, "message": "Datos del cliente no corresponden a la cuenta", "success": False}
    op["reference"] = _reference()
    await r.hset(name, mapping=op)
    return {"id": operation_id, "code": code, "reference": op["reference"], "success": True}


class SimulatedR4:
    def __init__(self, tenant_id: uuid.UUID) -> None:
        self._tenant = tenant_id

    async def send_payout(self, **_: Any) -> PayoutResult:
        mode = await get_mode(self._tenant)
        await events.redis().incr(f"banco:envios:{self._tenant}")
        if mode == "timeout":
            raise TimeoutError("El banco simulado no contesta")
        op = {"uuid": str(uuid.uuid4()), "code": "AC00", "message": "Operación en Espera de Respuesta del Receptor"}
        if mode == "approve":
            op |= {"code": "ACCP", "message": "Operación Aceptada", "reference": _reference()}
        elif mode == "reject":
            op |= {"code": "BE01", "message": "Datos no corresponden a la cuenta"}
        name = f"banco:op:{op['uuid']}"
        await events.redis().hset(name, mapping=op)
        await events.redis().expire(name, 7 * _DAY)
        return parse_payout(op)

    async def get_payout_status(self, *, key: str, operation_id: str | None) -> PayoutResult:
        if not operation_id:
            return PayoutResult("processing")
        return parse_payout(await events.redis().hgetall(f"banco:op:{operation_id}"))
