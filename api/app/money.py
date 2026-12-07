"""Montos: siempre en céntimos enteros. La conversión a Bs se redondea al céntimo (mitad hacia arriba)."""

from decimal import ROUND_HALF_UP, Decimal


def usd_to_bs_cents(usd_cents: int, rate: Decimal) -> int:
    return int((Decimal(usd_cents) * rate).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def cents_to_str(cents: int) -> str:
    """Formato de dos decimales con punto, como lo exige R4 (ej. 1765827 -> '17658.27')."""
    sign = "-" if cents < 0 else ""
    cents = abs(cents)
    return f"{sign}{cents // 100}.{cents % 100:02d}"
