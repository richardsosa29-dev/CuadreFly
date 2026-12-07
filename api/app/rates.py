"""Tasa BCV. En producción se consulta a diario con /MBbcv de R4; aquí se lee la guardada."""

from datetime import date
from decimal import Decimal

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .models import ExchangeRate


async def current_rate(session: AsyncSession, today: date | None = None) -> ExchangeRate:
    """La tasa del día o, si aún no se ha cargado, la última conocida."""
    stmt = select(ExchangeRate).order_by(ExchangeRate.day.desc()).limit(1)
    if today is not None:
        stmt = stmt.where(ExchangeRate.day <= today)
    rate = (await session.execute(stmt)).scalar_one_or_none()
    if rate is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Todavía no tenemos la tasa del día. Intenta en un momento.",
        )
    return rate


def rate_str(rate: Decimal) -> str:
    return f"{rate:.4f}"
