"""Tasa BCV automática desde DolarApi (https://dolarapi.com/docs/venezuela/).

`ve.dolarapi.com/v1/dolares/oficial` publica la tasa oficial del BCV (`promedio`) con la fecha a la
que aplica (`fechaActualizacion`). Se guarda una fila por día en `exchange_rates` con
source="dolarapi". Reglas:

- Una tasa cargada a mano (`manage tasa`) para ese día no se pisa: lo manual manda.
- Si la nueva tasa se aleja más de un 25 % de la última conocida, no se guarda y se avisa: es más
  probable un dato malo de la fuente que un salto real de un día para otro.
- Si la fuente falla, la tienda sigue con la última tasa guardada; `manage tasa` la corrige a mano.

Cuando R4 dé acceso a /MBbcv, esa consulta reemplaza a esta fuente sin tocar el resto.
"""

import asyncio
import json
import logging
import urllib.request
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal, InvalidOperation

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from .hours import TZ
from .models import ExchangeRate

log = logging.getLogger("cuadrefly.bcv")

SOURCE_URL = "https://ve.dolarapi.com/v1/dolares/oficial"
SOURCE = "dolarapi"
MAX_JUMP = Decimal("0.25")
MIN_RATE, MAX_RATE = Decimal("1"), Decimal("100000")


class RateError(Exception):
    """La fuente no respondió o respondió algo que no parece una tasa."""


@dataclass
class Quote:
    day: date
    rate: Decimal


def _download(url: str, timeout: float) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "CuadreFly/1.0 (tasa BCV)", "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:  # noqa: S310 (URL fija, https)
        return resp.read(64 * 1024)


def parse_quote(payload: bytes) -> Quote:
    try:
        data = json.loads(payload)
        if data.get("moneda") != "USD" or data.get("fuente") != "oficial":
            raise RateError(f"no es la tasa oficial en dólares: {data.get('moneda')}/{data.get('fuente')}")
        rate = Decimal(str(data["promedio"])).quantize(Decimal("0.0001"))
        stamp = datetime.fromisoformat(str(data["fechaActualizacion"]).replace("Z", "+00:00"))
    except RateError:
        raise
    except (ValueError, KeyError, TypeError, InvalidOperation) as exc:
        raise RateError(f"respuesta inesperada: {exc}") from exc
    if not MIN_RATE <= rate <= MAX_RATE:
        raise RateError(f"tasa fuera de rango: {rate}")
    day = stamp.astimezone(TZ).date() if stamp.tzinfo else stamp.date()
    return Quote(day=day, rate=rate)


async def fetch_quote(timeout: float = 15) -> Quote:
    try:
        payload = await asyncio.to_thread(_download, SOURCE_URL, timeout)
    except OSError as exc:  # sin red, DNS, tiempo agotado, HTTP 4xx/5xx
        raise RateError(f"no se pudo consultar {SOURCE_URL}: {exc}") from exc
    return parse_quote(payload)


async def store_quote(session: AsyncSession, quote: Quote) -> str:
    """Guarda la tasa del día. Devuelve qué pasó, en una frase para el registro."""
    row = (await session.execute(select(ExchangeRate).where(ExchangeRate.day == quote.day))).scalar_one_or_none()
    if row is not None and row.source == "manual":
        return f"{quote.day}: se mantiene la tasa cargada a mano ({row.rate}); la fuente dice {quote.rate}."

    previous = (
        await session.execute(
            select(ExchangeRate).where(ExchangeRate.day != quote.day).order_by(ExchangeRate.day.desc()).limit(1)
        )
    ).scalar_one_or_none()
    if previous is not None and previous.rate > 0:
        jump = abs(quote.rate - previous.rate) / previous.rate
        if jump > MAX_JUMP:
            raise RateError(
                f"la tasa del {quote.day} ({quote.rate}) se aleja {jump:.0%} de la del {previous.day} "
                f"({previous.rate}). No se guardó: revísala y cárgala a mano si es correcta."
            )

    if row is None:
        session.add(ExchangeRate(day=quote.day, rate=quote.rate, source=SOURCE))
        action = "guardada"
    elif row.rate == quote.rate:
        return f"{quote.day}: sin cambios ({quote.rate})."
    else:
        action = f"actualizada (antes {row.rate})"
        row.rate, row.source, row.fetched_at = quote.rate, SOURCE, func.now()
    await session.commit()
    return f"{quote.day}: tasa {quote.rate} Bs por dólar {action}."


async def refresh(session: AsyncSession) -> str:
    return await store_quote(session, await fetch_quote())
