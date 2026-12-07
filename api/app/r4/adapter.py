"""Traducción entre los avisos de R4 Conecta y el modelo de CuadreFly.

IMPORTANTE: los nombres de campo de este archivo son PROVISIONALES. Se armaron con lo que dice la
especificación (el aviso previo trae cédula, monto y teléfono del comercio; la notificación trae la
referencia) mientras llega la Guía de Integración R4 Conecta v3.1. Cuando la tengamos, solo cambia
este archivo y el simulador: la conciliación y la tienda no se tocan.
"""

import hashlib
import hmac
from dataclasses import dataclass
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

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
