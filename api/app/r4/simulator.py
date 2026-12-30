"""Banco simulado para los pagos salientes. Solo se usa con R4_MODE=simulator.

Recuerda cada operación por su clave, como debe hacerlo un banco: pedir dos veces lo mismo no paga dos
veces. Qué contesta lo decide la pantalla /banco: aprobar, rechazar o dejar en espera.
"""

import random
import uuid
from typing import Any, Literal

from .. import events
from .adapter import PayoutResult, cents_to_r4, parse_payout

Mode = Literal["approve", "reject", "wait"]
_DAY = 24 * 3600


async def set_mode(tenant_id: uuid.UUID, mode: Mode) -> None:
    await events.redis().set(f"banco:modo:{tenant_id}", mode, ex=_DAY)


async def get_mode(tenant_id: uuid.UUID) -> str:
    return await events.redis().get(f"banco:modo:{tenant_id}") or "approve"


def _reference() -> str:
    return str(random.randint(10_000_000, 99_999_999))


async def answer(key: str, code: str) -> dict[str, Any] | None:
    """El banco decide una operación que tenía. Devuelve el aviso /SIMF que mandaría."""
    r = events.redis()
    op = await r.hgetall(f"banco:op:{key}")
    if not op:
        return None
    op["Codigo"] = code
    if code == "ACCP":
        op["Referencia"] = _reference()
    await r.hset(f"banco:op:{key}", mapping=op)
    return op


class SimulatedR4:
    def __init__(self, tenant_id: uuid.UUID) -> None:
        self._tenant = tenant_id

    async def send_pagomovil_payout(self, *, key: str, amount_bs_cents: int, **_: Any) -> PayoutResult:
        r = events.redis()
        name = f"banco:op:{key}"
        if await r.hsetnx(name, "Id", key):  # operación nueva
            mode = await get_mode(self._tenant)
            op = {"IdOperacion": uuid.uuid4().hex[:12], "Monto": cents_to_r4(amount_bs_cents), "Codigo": "AC00"}
            if mode == "approve":
                op |= {"Codigo": "ACCP", "Referencia": _reference()}
            elif mode == "reject":
                op["Codigo"] = "BE01"
            await r.hset(name, mapping=op)
            await r.expire(name, 7 * _DAY)
            if mode == "wait":
                raise TimeoutError("El banco simulado no contesta")
        return parse_payout(await r.hgetall(name))

    async def get_payout_status(self, *, key: str, operation_id: str | None) -> PayoutResult:
        return parse_payout(await events.redis().hgetall(f"banco:op:{key}"))
