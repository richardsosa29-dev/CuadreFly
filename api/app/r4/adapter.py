"""Traducción entre los avisos de R4 Conecta y el modelo de CuadreFly.

IMPORTANTE: los nombres de campo de este archivo son PROVISIONALES. Se armaron con lo que dice la
especificación (el aviso previo trae cédula, monto y teléfono del comercio; la notificación trae la
referencia) mientras llega la Guía de Integración R4 Conecta v3.1. Cuando la tengamos, solo cambia
este archivo y el simulador: la conciliación y la tienda no se tocan.
"""

import hashlib
import hmac
import json
from dataclasses import dataclass, field
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any, Literal

import httpx

from ..config import settings
from ..hours import TZ
from ..orders import normalize_cedula, normalize_phone


@dataclass
class Consulta:
    """/R4consulta: R4 pregunta si acepta un pago antes de procesarlo."""

    cedula: str | None
    amount_bs_cents: int
    commerce_phone: str | None


@dataclass
class Notifica:
    """/R4notifica: el pago ya entró a la cuenta del comercio."""

    reference: str
    amount_bs_cents: int
    cedula: str | None
    payer_phone: str | None
    payer_bank: str | None
    commerce_phone: str | None
    paid_at: datetime | None


class PayloadError(ValueError):
    pass


def _amount(raw: Any) -> int:
    """R4 envía montos con dos decimales ('17658.27'). Se guardan en céntimos."""
    try:
        value = Decimal(str(raw).replace(",", "."))
    except (InvalidOperation, ValueError):
        raise PayloadError(f"Monto inválido: {raw!r}") from None
    if value <= 0:
        raise PayloadError("Monto no positivo")
    return int((value * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def _cedula(raw: Any) -> str | None:
    return normalize_cedula(str(raw)) if raw else None


def _phone(raw: Any) -> str | None:
    return normalize_phone(str(raw)) if raw else None


def parse_consulta(payload: dict[str, Any]) -> Consulta:
    return Consulta(
        cedula=_cedula(payload.get("IdCliente")),
        amount_bs_cents=_amount(payload.get("Monto")),
        commerce_phone=_phone(payload.get("TelefonoComercio")),
    )


def parse_notifica(payload: dict[str, Any]) -> Notifica:
    reference = str(payload.get("Referencia") or "").strip()
    if not reference.isdigit():
        raise PayloadError("Referencia ausente o inválida")
    paid_at = None
    if payload.get("FechaHora"):
        try:
            paid_at = datetime.fromisoformat(str(payload["FechaHora"])).astimezone(TZ)
        except ValueError:
            paid_at = None
    return Notifica(
        reference=reference,
        amount_bs_cents=_amount(payload.get("Monto")),
        cedula=_cedula(payload.get("IdCliente")),
        payer_phone=_phone(payload.get("TelefonoEmisor")),
        payer_bank=str(payload.get("BancoEmisor") or "")[:4] or None,
        commerce_phone=_phone(payload.get("TelefonoComercio")),
        paid_at=paid_at,
    )


def sign(commerce_token: str, body: bytes) -> str:
    """Firma HMAC-SHA256 de las llamadas salientes a R4, con el token Commerce del comercio."""
    return hmac.new(commerce_token.encode(), body, hashlib.sha256).hexdigest()


def cents_to_r4(cents: int) -> str:
    """Los montos van siempre con dos decimales."""
    return f"{cents // 100}.{cents % 100:02d}"


# --- Pagos salientes -------------------------------------------------------------------------
#
# Todo lo de aquí abajo es PROVISIONAL hasta tener el manual de R4: la ruta, los nombres de campo, qué
# se firma y los códigos. La especificación menciona /MBvuelto (Pago Móvil) y /CreditoInmediato.
#
# Regla de los códigos: solo se da por rechazado lo que seguro no movió dinero. Ante cualquier duda
# (sin respuesta, banco fuera de línea, código desconocido) el pago queda en espera y se consulta.

Outcome = Literal["paid", "processing", "failed", "returned"]

PAID_CODES = {"00", "ACCP"}
RETURNED_CODES = {"RETURNED"}
REJECTED_CODES = {
    "51": "La cuenta de la tienda en R4 no tiene saldo suficiente.",
    "AM04": "La cuenta de la tienda en R4 no tiene saldo suficiente.",
    "56": "El teléfono no está afiliado a esa cédula en ese banco.",
    "BE01": "El teléfono no está afiliado a esa cédula en ese banco.",
}


@dataclass
class PayoutResult:
    outcome: Outcome
    code: str | None = None
    message: str | None = None
    reference: str | None = None
    operation_id: str | None = None
    raw: dict[str, Any] = field(default_factory=dict)


@dataclass
class PayoutNotice:
    """/SIMF: resultado de un pago que estaba en espera."""

    key: str
    amount_bs_cents: int | None
    result: PayoutResult


# Lo único que se guarda de una respuesta: ni cédula, ni teléfono, ni cuenta.
_SAFE_FIELDS = ("Id", "IdOperacion", "Codigo", "Mensaje", "Referencia", "Monto", "FechaHora")


def sanitize(payload: dict[str, Any]) -> dict[str, Any]:
    return {k: str(payload[k])[:200] for k in _SAFE_FIELDS if payload.get(k) is not None}


def parse_payout(payload: dict[str, Any]) -> PayoutResult:
    code = str(payload.get("Codigo") or "").strip().upper()[:20] or None
    outcome: Outcome = "processing"
    message = str(payload.get("Mensaje") or "").strip()[:300] or None
    if code in PAID_CODES:
        outcome = "paid"
    elif code in RETURNED_CODES:
        outcome = "returned"
    elif code in REJECTED_CODES:
        outcome, message = "failed", REJECTED_CODES[code]
    return PayoutResult(
        outcome=outcome,
        code=code,
        message=message,
        reference=str(payload.get("Referencia") or "").strip()[:40] or None,
        operation_id=str(payload.get("IdOperacion") or "").strip()[:60] or None,
        raw=sanitize(payload),
    )


def parse_payout_notice(payload: dict[str, Any]) -> PayoutNotice:
    key = str(payload.get("Id") or "").strip()
    if not key:
        raise PayloadError("Aviso SIMF sin identificador")
    amount = _amount(payload["Monto"]) if payload.get("Monto") is not None else None
    return PayoutNotice(key=key, amount_bs_cents=amount, result=parse_payout(payload))


class R4Adapter:
    """Envía pagos desde la cuenta R4 de un comercio."""

    def __init__(self, commerce_token: str, origin_account: str) -> None:
        self._token = commerce_token
        self._origin = origin_account

    async def send_pagomovil_payout(
        self, *, key: str, amount_bs_cents: int, cedula: str, phone: str, bank_code: str, concept: str
    ) -> PayoutResult:
        return await self._post(
            settings.r4_disbursement_path,
            {
                "Id": key,  # si R4 lo respeta, repetir la llamada no paga dos veces
                "CuentaOrigen": self._origin,
                "Cedula": cedula,
                "Telefono": phone,
                "Banco": bank_code,
                "Monto": cents_to_r4(amount_bs_cents),
                "Concepto": concept,
            },
        )

    async def get_payout_status(self, *, key: str, operation_id: str | None) -> PayoutResult:
        return await self._post(settings.r4_payout_status_path, {"Id": key, "IdOperacion": operation_id or ""})

    async def _post(self, path: str, payload: dict[str, Any]) -> PayoutResult:
        body = json.dumps(payload, separators=(",", ":")).encode()
        headers = {"Content-Type": "application/json", "Authorization": sign(self._token, body)}
        async with httpx.AsyncClient(base_url=settings.r4_base_url, timeout=20) as http:
            r = await http.post(path, content=body, headers=headers)
        if r.status_code >= 500:
            return PayoutResult("processing", code=f"HTTP_{r.status_code}", message="R4 no respondió bien.")
        data = r.json()
        if not isinstance(data, dict):
            raise PayloadError("Respuesta inesperada de R4")
        return parse_payout(data)
