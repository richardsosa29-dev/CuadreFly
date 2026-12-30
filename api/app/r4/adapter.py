"""Traducción entre R4 Conecta y el modelo de CuadreFly, según la Guía de Integración R4 Conecta v3.1.

Es el único archivo, junto con el simulador, que conoce los nombres de campo, las firmas y los códigos.
"""

import hashlib
import hmac
from dataclasses import dataclass, field
from datetime import date, datetime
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
    network = str(payload.get("CodigoRed") or "00").strip()
    if network != "00":
        raise PayloadError(f"La red no aprobó el pago (código {network[:10]})")
    reference = str(payload.get("Referencia") or "").strip()
    if not reference.isdigit():
        raise PayloadError("Referencia ausente o inválida")
    paid_at = None
    if payload.get("FechaHora"):
        try:
            paid_at = datetime.fromisoformat(str(payload["FechaHora"])).astimezone(TZ)
        except ValueError:
            paid_at = None
    # En una transferencia a número de teléfono, este campo trae la cédula de quien paga (guía, sección 2.1).
    sender = str(payload.get("TelefonoEmisor") or "").strip()
    is_cedula = sender[:1].upper() in tuple("VEJPG")
    bank = str(payload.get("BancoEmisor") or "").strip()
    return Notifica(
        reference=reference,
        amount_bs_cents=_amount(payload.get("Monto")),
        cedula=_cedula(sender) if is_cedula else _cedula(payload.get("IdCliente")),
        payer_phone=None if is_cedula else _phone(sender),
        payer_bank=bank.zfill(4)[:4] if bank else None,  # R4 lo manda sin el cero: «134»
        commerce_phone=_phone(payload.get("TelefonoComercio")),
        paid_at=paid_at,
    )


def sign(commerce_token: str, *fields: str) -> str:
    """HMAC-SHA256 en hexadecimal de los campos pegados, con el token Commerce de la tienda como llave."""
    return hmac.new(commerce_token.encode(), "".join(fields).encode(), hashlib.sha256).hexdigest()


def cents_to_r4(cents: int) -> str:
    """Los montos van siempre con dos decimales."""
    return f"{cents // 100}.{cents % 100:02d}"


def phone_to_r4(phone: str) -> str:
    """584145551234 -> 04145551234."""
    return "0" + phone[2:]


# --- Pagos salientes: Crédito Inmediato (guía, sección 2.5.1) ------------------------------------
#
# Se elige sobre /MBvuelto porque es para pagar a terceros y devuelve un `uuid` que se puede consultar.
# La petición NO lleva un identificador nuestro: si se manda dos veces, R4 paga dos veces. Por eso
# r4/payouts.py marca el pago antes de llamar y nunca lo reenvía.
#
# Regla de los códigos: solo se da por rechazado lo que seguro no movió dinero. Ante la duda (sin
# respuesta, banco fuera de línea, duplicado, falla técnica, código desconocido) queda en espera.

Outcome = Literal["paid", "processing", "failed", "returned"]

PAID_CODES = {"ACCP", "00"}
_DATA = "La cédula no coincide con el titular de esa cuenta o teléfono."
_OUR_SIDE = "R4 no aceptó las credenciales de la tienda o la IP del servidor. Avísale a soporte."
REJECTED_CODES = {
    "BE01": _DATA,
    "AM04": "La cuenta de la tienda en R4 no tiene saldo suficiente.",
    "AM02": "El monto pasa el límite que permite el banco.",
    "AC01": "El número de cuenta no es correcto.",
    "AC04": "La cuenta de destino está cerrada.",
    "AC06": "La cuenta de destino está bloqueada.",
    "AC09": "La cuenta de destino no recibe bolívares.",
    "AG01": "El banco no permite este tipo de operación en esa cuenta.",
    "AG10": "Ese banco está suspendido.",
    "BE20": "El nombre del beneficiario es muy largo.",
    "CH20": "El monto no tiene el formato correcto.",
    "DS02": "La operación se canceló.",
    "DT03": "Hoy no es día bancario.",
    "FF05": "R4 no tiene activado este servicio para la tienda.",
    "FF07": "R4 no tiene activado este servicio para la tienda.",
    "RC08": "Ese código de banco no existe.",
    "RJCT": "El banco de destino lo rechazó.",
    "TM01": "Está fuera del horario permitido.",
    "08": _OUR_SIDE,
    "15": _OUR_SIDE,
    "30": _OUR_SIDE,
}


@dataclass
class PayoutResult:
    outcome: Outcome
    code: str | None = None
    message: str | None = None
    reference: str | None = None
    operation_id: str | None = None  # el `uuid` de R4
    raw: dict[str, Any] = field(default_factory=dict)


@dataclass
class PayoutTo:
    """A dónde va: un teléfono con su banco, o una cuenta de 20 dígitos."""

    cedula: str
    phone: str | None = None
    bank_code: str | None = None
    account: str | None = None


# Lo único que se guarda de una respuesta: ni cédula, ni teléfono, ni cuenta.
_SAFE_FIELDS = ("id", "uuid", "code", "message", "mensaje", "reference", "success")


def sanitize(payload: dict[str, Any]) -> dict[str, Any]:
    return {k: str(payload[k])[:200] for k in _SAFE_FIELDS if payload.get(k) is not None}


def parse_payout(payload: dict[str, Any]) -> PayoutResult:
    """La respuesta de Crédito Inmediato, la de /ConsultarOperaciones o un aviso /SIMF."""
    code = str(payload.get("code") or "").strip().upper()[:20] or None
    outcome: Outcome = "processing"
    # R4 escribe «message» o «mensaje» según el servicio.
    message = str(payload.get("message") or payload.get("mensaje") or "").strip()[:300] or None
    if code in PAID_CODES:
        outcome = "paid"
    elif code in REJECTED_CODES:
        outcome, message = "failed", REJECTED_CODES[code]
    return PayoutResult(
        outcome=outcome,
        code=code,
        message=message,
        reference=str(payload.get("reference") or "").strip()[:40] or None,
        operation_id=str(payload.get("uuid") or payload.get("id") or "").strip()[:60] or None,
        raw=sanitize(payload),
    )


class R4Adapter:
    """Paga desde la cuenta R4 de una tienda: el token Commerce es suyo y R4 sabe qué cuenta le toca."""

    def __init__(self, commerce_token: str) -> None:
        self._token = commerce_token

    async def send_payout(self, *, key: str, amount_bs_cents: int, to: PayoutTo, concept: str) -> PayoutResult:
        amount = cents_to_r4(amount_bs_cents)
        if to.account:
            return await self._post(
                "/CICuentas",
                {"Cedula": to.cedula, "Cuenta": to.account, "Monto": amount, "Concepto": concept},
                sign(self._token, to.cedula, to.account, amount),
            )
        assert to.phone and to.bank_code
        phone = phone_to_r4(to.phone)
        return await self._post(
            "/CreditoInmediato",
            {"Banco": to.bank_code, "Cedula": to.cedula, "Telefono": phone, "Monto": amount, "Concepto": concept},
            sign(self._token, to.bank_code, to.cedula, phone, amount),
        )

    async def get_payout_status(self, *, key: str, operation_id: str | None) -> PayoutResult:
        if not operation_id:  # sin `uuid` R4 no tiene cómo buscarla
            return PayoutResult("processing")
        # La guía lo llama «Id» en el texto y en la firma, y «uuid» en el ejemplo de la petición.
        return await self._post("/ConsultarOperaciones", {"uuid": operation_id}, sign(self._token, operation_id))

    async def check_connection(self, day: date) -> tuple[bool, str]:
        """Consulta la tasa BCV (guía, sección 3.3): pasa por el token, la firma y la IP, y no mueve dinero."""
        r = await self._send("/MBbcv", {"Moneda": "USD", "Fechavalor": day.isoformat()}, sign(self._token, day.isoformat(), "USD"))
        data = r.json() if r.status_code < 500 else {}
        code = str(data.get("code") or "").strip().upper() if isinstance(data, dict) else ""
        if code == "00":
            return True, "La conexión funciona: R4 aceptó el token y la IP del servidor."
        if code == "15":
            return False, "R4 no reconoce ese token Commerce. Revisa que esté completo."
        if code == "08":
            return False, "R4 rechazó la firma. Vuelve a copiar el token Commerce."
        if code == "30" or r.status_code in (401, 403):
            return False, "R4 no aceptó la IP del servidor. Regístrala en tu cuenta R4: Solicitudes, Gestión de IPs."
        return False, f"R4 contestó con un código que no esperábamos ({code[:20] or r.status_code}). Avísale a soporte."

    async def _send(self, path: str, payload: dict[str, Any], signature: str) -> httpx.Response:
        headers = {"Authorization": signature, "Commerce": self._token}
        async with httpx.AsyncClient(base_url=settings.r4_base_url, timeout=30) as http:
            return await http.post(path, json=payload, headers=headers)

    async def _post(self, path: str, payload: dict[str, Any], signature: str) -> PayoutResult:
        r = await self._send(path, payload, signature)
        if r.status_code >= 500:
            return PayoutResult("processing", code=f"HTTP_{r.status_code}", message="R4 no respondió bien.")
        data = r.json()
        if not isinstance(data, dict):
            raise PayloadError("Respuesta inesperada de R4")
        return parse_payout(data)
