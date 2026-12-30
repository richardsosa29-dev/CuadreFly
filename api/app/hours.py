"""Horario de la tienda: si está abierta ahora y cuándo abre."""

from dataclasses import dataclass
from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from .config import settings
from .models import BusinessHours, Tenant

TZ = ZoneInfo(settings.timezone)
DAYS = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"]


@dataclass
class StoreStatus:
    is_open: bool
    next_open_at: datetime | None
    message: str | None


def _fmt_time(dt: datetime) -> str:
    hour = dt.hour % 12 or 12
    suffix = "a. m." if dt.hour < 12 else "p. m."
    return f"{hour}:{dt.minute:02d} {suffix}"


def store_status(tenant: Tenant, hours: list[BusinessHours], now: datetime | None = None) -> StoreStatus:
    now = (now or datetime.now(TZ)).astimezone(TZ)
    by_day: dict[int, list[BusinessHours]] = {}
    for h in hours:
        by_day.setdefault(h.weekday, []).append(h)

    if tenant.accepting_orders:
        for h in by_day.get(now.weekday(), []):
            if h.opens_at <= now.time() < h.closes_at:
                return StoreStatus(is_open=True, next_open_at=None, message=None)

    # Buscar la próxima apertura en los próximos 7 días.
    for offset in range(0, 8):
        day = now + timedelta(days=offset)
        for h in sorted(by_day.get(day.weekday(), []), key=lambda x: x.opens_at):
            opens = day.replace(hour=h.opens_at.hour, minute=h.opens_at.minute, second=0, microsecond=0)
            if opens > now:
                if offset == 0:
                    when = "hoy"
                elif offset == 1:
                    when = "mañana"
                else:
                    when = f"el {DAYS[opens.weekday()]}"
                return StoreStatus(False, opens, f"Abrimos {when} a las {_fmt_time(opens)}")
    return StoreStatus(False, None, "Por ahora no estamos recibiendo pedidos")


def format_when(dt: datetime, now: datetime | None = None) -> str:
    """'Hoy, 1:00 p. m.', 'Mañana, 7:30 p. m.' o 'Sábado 12, 1:00 p. m.'."""
    now = (now or datetime.now(TZ)).astimezone(TZ)
    dt = dt.astimezone(TZ)
    delta = (dt.date() - now.date()).days
    if delta == 0:
        day = "Hoy"
    elif delta == 1:
        day = "Mañana"
    else:
        day = f"{DAYS[dt.weekday()].capitalize()} {dt.day}"
    return f"{day}, {_fmt_time(dt)}"


def schedule_slots(tenant: Tenant, hours: list[BusinessHours], now: datetime | None = None) -> list[datetime]:
    """Inicios de franja programables: dentro del horario y después del tiempo de preparación."""
    now = (now or datetime.now(TZ)).astimezone(TZ)
    earliest = now + timedelta(minutes=tenant.prep_minutes)
    step = timedelta(minutes=tenant.slot_minutes)
    slots: list[datetime] = []
    for offset in range(tenant.schedule_days_ahead):
        day = (now + timedelta(days=offset)).replace(hour=0, minute=0, second=0, microsecond=0)
        for h in sorted((h for h in hours if h.weekday == day.weekday()), key=lambda x: x.opens_at):
            start = day.replace(hour=h.opens_at.hour, minute=h.opens_at.minute)
            end = day.replace(hour=h.closes_at.hour, minute=h.closes_at.minute)
            # Se deja la primera franja para preparar: no se entrega justo al abrir.
            t = start + step
            while t <= end:
                if t >= earliest:
                    slots.append(t)
                t += step
    return slots


def in_window(moment: time, start: time, end: time) -> bool:
    """Si una hora cae en la ventana, que puede pasar de medianoche (21:00 a 5:00)."""
    if start == end:
        return False
    return start <= moment < end if start < end else moment >= start or moment < end
