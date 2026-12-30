"""Seguimiento del delivery: qué ve cada quien en el mapa y el enlace del motorizado.

El enlace del pedido se puede reenviar, así que la página pública enseña lo mínimo: el pin del cliente
mientras el pedido está abierto y la moto solo mientras va en camino. Al entregar se borra su posición.
"""

import uuid
from datetime import UTC, datetime, timedelta

import jwt
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from . import events
from .config import settings
from .delivery_pricing import Point
from .models import Order

_AUDIENCE = "driver"
DRIVER_HOURS = 12
CLOSED = ("delivered", "cancelled")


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


def order_map(order: Order) -> OrderMap | None:
    if order.dropoff_lat is None or order.pickup_lat is None or order.status in CLOSED:
        return None
    driver = None
    if order.status == "on_the_way" and order.driver_lat is not None and order.driver_updated_at is not None:
        driver = DriverPosition(
            lat=order.driver_lat,
            lng=order.driver_lng,
            heading=order.driver_heading,
            updated_at=order.driver_updated_at,
        )
    return OrderMap(
        store=Point(lat=order.pickup_lat, lng=order.pickup_lng),
        dropoff=Point(lat=order.dropoff_lat, lng=order.dropoff_lng),
        route=order.route_polyline or {},
        distance_km=float(order.distance_km or 0),
        duration_min=order.duration_min or 0,
        driver=driver,
    )


def forget_driver(order: Order) -> None:
    order.driver_lat = order.driver_lng = order.driver_heading = order.driver_updated_at = None


async def move_driver(session: AsyncSession, order: Order, lat: float, lng: float, heading: float | None) -> None:
    """Guarda la posición y la avisa al cliente y al panel."""
    order.driver_lat, order.driver_lng, order.driver_heading = lat, lng, heading
    order.driver_updated_at = datetime.now(UTC)
    await session.commit()
    position = {"lat": lat, "lng": lng, "heading": heading, "updated_at": order.driver_updated_at.isoformat()}
    await events.publish_order(order.id, "driver.location_updated", driver=position)
    await events.publish(order.tenant_id, "driver.location_updated", order_id=str(order.id), driver=position)


def driver_token(order: Order) -> str:
    payload = {"oid": str(order.id), "aud": _AUDIENCE, "exp": datetime.now(UTC) + timedelta(hours=DRIVER_HOURS)}
    return jwt.encode(payload, settings.jwt_secret, algorithm="HS256")


def read_driver_token(token: str) -> uuid.UUID | None:
    try:
        data = jwt.decode(
            token, settings.jwt_secret, algorithms=["HS256"], audience=_AUDIENCE, options={"require": ["exp", "aud"]}
        )
        return uuid.UUID(data["oid"])
    except (jwt.PyJWTError, KeyError, ValueError):
        return None
