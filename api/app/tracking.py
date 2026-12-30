"""Seguimiento del delivery: etapas, posición de la moto, qué ve cada quien y el enlace del motorizado.

El enlace del pedido se puede reenviar, así que la página pública enseña lo mínimo: el pin del cliente
mientras el pedido está abierto y la moto solo mientras va hacia él. Al entregar se borra su posición.

`Order.status` sigue siendo el estado del tablero. `Order.delivery_stage` guarda el detalle del reparto:
    (vacía) -> at_store -> picked_up -> on_the_way -> arriving -> delivered
"""

import logging
import time
import uuid
from datetime import UTC, datetime, timedelta

import h3
import jwt
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from . import events
from .config import settings
from .geo import H3_RES, Point
from .models import Order
from .routing import haversine_km

log = logging.getLogger(__name__)

_AUDIENCE = "driver"
DRIVER_HOURS = 12
CLOSED = ("delivered", "cancelled")
# Pedidos que un motorizado puede tener entre manos (sin pagar todavía no se despacha).
RIDER_OPEN = ("new", "preparing", "ready", "on_the_way")


class DriverPosition(BaseModel):
    lat: float
    lng: float
    heading: float | None
    updated_at: datetime


class OrderMap(BaseModel):
    store: Point
    dropoff: Point
    route: dict
    distance_km: float
    duration_min: int
    driver: DriverPosition | None


def driver_position(order: Order) -> DriverPosition | None:
    if order.status in CLOSED or order.driver_lat is None or order.driver_updated_at is None:
        return None
    return DriverPosition(
        lat=order.driver_lat, lng=order.driver_lng, heading=order.driver_heading, updated_at=order.driver_updated_at
    )


def order_map(order: Order, staff: bool = False) -> OrderMap | None:
    """El mapa de un pedido abierto. El cliente solo ve la moto cuando ya va hacia él; el comercio, siempre."""
    if order.dropoff_lat is None or order.pickup_lat is None or order.status in CLOSED:
        return None
    return OrderMap(
        store=Point(lat=order.pickup_lat, lng=order.pickup_lng),
        dropoff=Point(lat=order.dropoff_lat, lng=order.dropoff_lng),
        route=order.route_polyline or {},
        distance_km=float(order.distance_km or 0),
        duration_min=order.duration_min or 0,
        driver=driver_position(order) if staff or order.status == "on_the_way" else None,
    )


# --- Etapas ---------------------------------------------------------------------------

# Se puede saltar lo que quedó sin marcar, pero no retroceder.
NEXT_STAGE: dict[str | None, tuple[str, ...]] = {
    None: ("at_store", "picked_up", "on_the_way"),
    "at_store": ("picked_up", "on_the_way"),
    "picked_up": ("on_the_way",),
    "on_the_way": ("arriving", "delivered"),
    "arriving": ("delivered",),
}


def set_status(order: Order, status: str) -> None:
    """Cambia el estado del tablero y deja la etapa del reparto de acuerdo con él."""
    order.status = status
    if status == "on_the_way":
        order.delivery_stage = "on_the_way"
    if status in CLOSED:
        order.delivery_stage = "delivered" if status == "delivered" and order.fulfillment == "delivery" else None
        order.driver_lat = order.driver_lng = order.driver_heading = order.driver_updated_at = None
    if status == "delivered":
        order.delivered_at = datetime.now(UTC)


async def announce(order: Order) -> None:
    """Avisa el cambio al panel y a la página del cliente."""
    data = {"status": order.status, "stage": order.delivery_stage}
    await events.publish(order.tenant_id, "order.updated", order_id=str(order.id), **data)
    await events.publish_order(order.id, "order.updated", **data)


# --- Posición -------------------------------------------------------------------------

MAX_KMH = 160
MAX_ACCURACY_M = 200
MAX_AGE = timedelta(minutes=10)


def plausible(order: Order, lat: float, lng: float, accuracy: float | None, at: datetime, now: datetime) -> bool:
    """Descarta lecturas imprecisas, viejas, desordenadas o que exigirían volar desde la anterior."""
    if accuracy is not None and accuracy > MAX_ACCURACY_M:
        return False
    if at < now - MAX_AGE:
        return False
    if order.driver_updated_at is None or order.driver_lat is None:
        return True
    seconds = (at - order.driver_updated_at).total_seconds()
    if seconds <= 0:
        return False
    # Margen fijo: dos lecturas buenas del mismo punto pueden diferir decenas de metros.
    allowed = 0.1 + (accuracy or 0) / 1000 + MAX_KMH * seconds / 3600
    return haversine_km(order.driver_lat, order.driver_lng, lat, lng) <= allowed


def place_driver(order: Order, lat: float, lng: float, heading: float | None, at: datetime | None = None) -> None:
    order.driver_lat, order.driver_lng, order.driver_heading = lat, lng, heading
    order.driver_updated_at = at or datetime.now(UTC)


async def announce_driver(order: Order, battery: int | None = None) -> None:
    position = driver_position(order)
    if position is None:
        return
    data = position.model_dump(mode="json")
    await events.publish(
        order.tenant_id, "driver.location_updated", order_id=str(order.id), driver=data, battery=battery
    )
    if order.status == "on_the_way":  # antes de salir hacia el cliente, solo lo ve el comercio
        await events.publish_order(order.id, "driver.location_updated", driver=data)


# --- Motorizados activos: la oferta del motor de precios ------------------------------

ACTIVE_SECONDS = 120


async def report_rider(tenant_id: uuid.UUID, rider: str, lat: float, lng: float) -> None:
    """Anota en qué hexágono está cada motorizado. Vive en Redis y vence solo: no es un historial."""
    key = f"riders:{tenant_id}"
    try:
        await events.redis().hset(key, rider, f"{h3.latlng_to_cell(lat, lng, H3_RES)}|{int(time.time())}")
        await events.redis().expire(key, ACTIVE_SECONDS)
    except Exception:  # noqa: BLE001 - sin este dato el precio se calcula como si no hubiera motorizados
        log.warning("No se pudo anotar el motorizado activo")


async def active_riders(tenant_id: uuid.UUID, cells: set[str]) -> int:
    """Cuántos motorizados de la tienda transmiten ahora dentro de esos hexágonos."""
    try:
        rows = await events.redis().hgetall(f"riders:{tenant_id}")
    except Exception:  # noqa: BLE001
        return 0
    since = time.time() - ACTIVE_SECONDS
    return sum(1 for v in rows.values() if v.split("|")[0] in cells and int(v.split("|")[1]) >= since)


# --- Enlace de un solo pedido ---------------------------------------------------------


def driver_token(order: Order) -> str:
    payload = {
        "oid": str(order.id),
        "v": order.rider_link_version,  # al anular el enlace o reasignar, los anteriores dejan de servir
        "aud": _AUDIENCE,
        "exp": datetime.now(UTC) + timedelta(hours=DRIVER_HOURS),
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm="HS256")


def read_driver_token(token: str) -> tuple[uuid.UUID, int] | None:
    try:
        data = jwt.decode(
            token, settings.jwt_secret, algorithms=["HS256"], audience=_AUDIENCE, options={"require": ["exp", "aud"]}
        )
        return uuid.UUID(data["oid"]), int(data["v"])
    except (jwt.PyJWTError, KeyError, ValueError, TypeError):
        return None


async def drop_links(session: AsyncSession, order: Order) -> None:
    order.rider_link_version = Order.rider_link_version + 1
    await session.flush()
    await session.refresh(order, ["rider_link_version"])
