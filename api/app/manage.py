"""Tareas de administración en el servidor.

    python -m app.manage crear-admin correo@dominio.com "Nombre Apellido"
    python -m app.manage tasa 36,5412          # tasa BCV de hoy (Bs por dólar)
    python -m app.manage tasa 36,5412 2026-12-09

`crear-admin` crea (o reactiva) un superadmin con una contraseña temporal que se muestra una sola
vez; al entrar, el panel le pide cambiarla. `tasa` guarda la tasa BCV del día mientras no esté
conectada la consulta diaria a /MBbcv de R4: sin tasa cargada, la tienda no puede cobrar en Bs.
"""

import asyncio
import secrets
import sys
from datetime import date, datetime
from decimal import Decimal, InvalidOperation

from sqlalchemy import select

from .db import SessionLocal
from .hours import TZ
from .models import ExchangeRate, User
from .security import hash_password


async def crear_admin(email: str, name: str) -> None:
    email = email.strip().lower()
    if "@" not in email or len(name.strip()) < 2:
        sys.exit('Uso: python -m app.manage crear-admin correo@dominio.com "Nombre Apellido"')
    password = secrets.token_urlsafe(12)
    async with SessionLocal() as session:
        user = (await session.execute(select(User).where(User.email == email))).scalar_one_or_none()
        if user is None:
            user = User(email=email, full_name=name.strip(), password_hash="")
            session.add(user)
        user.is_superadmin = True
        user.password_hash = hash_password(password)
        user.must_change_password = True
        await session.commit()
    print(f"Superadmin listo: {email}")
    print(f"Contraseña temporal (se muestra una sola vez): {password}")
    print("Al entrar a /panel se pedirá cambiarla.")


def _parse_rate(raw: str) -> Decimal:
    """Acepta «36,5412», «36.5412» o «1.234,56»."""
    text = raw.strip()
    if "," in text:
        text = text.replace(".", "").replace(",", ".")
    try:
        return Decimal(text)
    except InvalidOperation:
        sys.exit("La tasa no es un número. Ejemplo: 36,5412")


async def tasa(raw: str, day_raw: str | None) -> None:
    value = _parse_rate(raw)
    if not Decimal("1") <= value <= Decimal("100000"):
        sys.exit("La tasa debe estar entre 1 y 100.000 Bs por dólar.")
    day = date.fromisoformat(day_raw) if day_raw else datetime.now(TZ).date()
    async with SessionLocal() as session:
        row = (await session.execute(select(ExchangeRate).where(ExchangeRate.day == day))).scalar_one_or_none()
        if row is None:
            session.add(ExchangeRate(day=day, rate=value, source="manual"))
        else:
            row.rate = value
            row.source = "manual"
        await session.commit()
    print(f"Tasa BCV del {day.isoformat()}: {value} Bs por dólar.")


def main(argv: list[str]) -> None:
    if len(argv) >= 3 and argv[0] == "crear-admin":
        asyncio.run(crear_admin(argv[1], " ".join(argv[2:])))
    elif len(argv) in (2, 3) and argv[0] == "tasa":
        asyncio.run(tasa(argv[1], argv[2] if len(argv) == 3 else None))
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
