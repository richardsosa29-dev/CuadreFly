"""Freno a los pedidos falsos en la tienda pública (el pedido manual de la caja no pasa por aquí).

El límite fino va por teléfono: pocos pedidos sin atender y pocos por hora en cada tienda. El de la
conexión es holgado a propósito: las operadoras móviles sacan a muchos clientes por la misma IP, y
uno estricto dejaría afuera a gente de verdad. Se cuenta solo cuando el pedido ya es válido, así que
corregir un dato y reintentar no gasta intentos.
"""

import ipaddress

from fastapi import HTTPException, status
from sqlalchemy import func, select

from . import ratelimit
from .config import settings
from .models import Order
from .tenancy import TenantContext

_HOUR = 3600
_TEN_MINUTES = 600


def network(ip: str) -> str:
    """En IPv6 cada casa recibe millones de direcciones: se cuenta por su red (/64), no por una sola."""
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return ip
    if addr.version == 4:
        return str(addr)
    if addr.ipv4_mapped:
        return str(addr.ipv4_mapped)
    return str(ipaddress.ip_network(f"{addr}/64", strict=False).network_address)


def _too_many(message: str) -> HTTPException:
    return HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, message)


async def check(ctx: TenantContext, phone: str, ip: str) -> None:
    """Deja pasar el pedido o responde 429 con un mensaje que el cliente entiende."""
    # Los de Pago Móvil no cuentan aquí: no llegan a la cocina hasta que se pagan.
    waiting = (
        await ctx.session.execute(
            select(func.count()).where(
                Order.tenant_id == ctx.tenant_id,
                Order.customer_phone == phone,
                Order.status == "new",
                Order.channel == "whatsapp",
            )
        )
    ).scalar_one()
    if waiting >= settings.orders_waiting_per_phone:
        raise _too_many(
            f"Ya tienes {waiting} pedidos esperando respuesta del restaurante. Escríbele por WhatsApp para "
            "confirmarlos o cambiarlos."
        )

    source = f"{ctx.tenant_id}:{network(ip)}"
    if (
        await ratelimit.count(f"order:ip10:{source}", _TEN_MINUTES) > settings.orders_per_ip_10min
        or await ratelimit.count(f"order:ip60:{source}", _HOUR) > settings.orders_per_ip_hour
    ):
        raise _too_many(
            "Estamos recibiendo demasiados pedidos desde tu conexión. Espera unos minutos o escribe al restaurante "
            "por WhatsApp."
        )
    if await ratelimit.count(f"order:phone:{ctx.tenant_id}:{phone}", _HOUR) > settings.orders_per_phone_hour:
        raise _too_many(
            "Hiciste varios pedidos en la última hora. Para agregar otro, escribe al restaurante por WhatsApp."
        )
