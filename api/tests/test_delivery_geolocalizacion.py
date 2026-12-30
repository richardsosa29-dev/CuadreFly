"""Delivery por GPS: tarifa por ruta, polígonos, demanda H3, cotización firmada y moto en vivo.

Las que cambian la configuración usan Brasa y Pan subida a Crece (fixtures de test_planes) y la dejan
como estaba. El ambiente de pruebas no tiene proveedor de rutas: la distancia es línea recta × 1,35.
"""

import asyncio
import time as clock
import uuid
from datetime import UTC, datetime, time, timedelta
from decimal import Decimal

import httpx
import jwt
import pytest
from sqlalchemy import delete, select

from app import delivery_pricing as dp
from app import events, routing
from app.config import settings
from app.hours import in_window
from app.models import Customer, DeliveryPricing, Order, Tenant
from app.money import usd_to_bs_cents

from .conftest import client, login
from .test_planes import DELIVERY, PANEL, SLUG, STORE, boss, db, growing, plan, plato, store  # noqa: F401

PRICING = f"{DELIVERY}/pricing"
LOCAL = {"lat": 10.44025, "lng": -66.83805}
CERCA = {"lat": 10.4480, "lng": -66.8380}  # ~0,9 km en línea recta: entra en la tarifa base
LEJOS = {"lat": 10.4650, "lng": -66.8380}  # ~2,75 km en línea recta


def cuadro(name: str, kind: str, p: dict, **extra) -> dict:
    d, (x, y) = 0.003, (p["lng"], p["lat"])
    ring = [[x - d, y - d], [x + d, y - d], [x + d, y + d], [x - d, y + d], [x - d, y - d]]
    return {
        "type": "Feature",
        "properties": {"name": name, "kind": kind, **extra},
        "geometry": {"type": "Polygon", "coordinates": [ring]},
    }


BASE = {
    "mode": "route", "store": LOCAL, "base_fee_usd_cents": 150, "min_fee_usd_cents": 100, "included_km": 2,
    "cost_per_km_usd_cents": 50, "cost_per_min_usd_cents": 0, "max_delivery_radius_km": 5,
    "commercial_subsidy_usd_cents": 0, "rain_active": False, "rain_surcharge_pct": 20, "night_surcharge_pct": 0,
    "night_from": "21:00", "night_to": "05:00", "surge_enabled": False, "surge_from_orders": 2, "surge_max_pct": 50,
    "zones": {"type": "FeatureCollection", "features": []},
}  # fmt: skip


@pytest.fixture
def gps(growing, boss):  # noqa: F811
    before = boss.get(PRICING).json()

    def configure(**changes) -> dict:
        r = boss.put(PRICING, json={**BASE, **changes})
        assert r.status_code == 200, r.text
        return r.json()

    configure()
    yield configure
    assert boss.put(PRICING, json=before).status_code == 200


def draft(p: dict, **extra) -> dict:
    return {"fulfillment": "delivery", "dropoff": p, "items": [{"product_id": plato(), "quantity": 10, "option_ids": []}], **extra}


def ip() -> dict:
    return {"CF-Connecting-IP": f"10.8.{uuid.uuid4().int % 250}.{uuid.uuid4().int % 250}"}


def cotizar(p: dict, **extra) -> dict:
    r = client().post(f"{STORE}/quote", json=draft(p, **extra), headers=ip())
    assert r.status_code == 200, r.text
    return r.json()


def pedir(p: dict, token: str | None, **extra) -> httpx.Response:
    phone = f"0412-{uuid.uuid4().int % 10**7:07d}"
    body = draft(
        p, address="Casa de prueba", customer={"name": "Cliente Mapa", "phone": phone},
        payment_method="efectivo_usd", send_via="whatsapp", delivery_token=token, **extra,
    )  # fmt: skip
    return client().post(f"{STORE}/orders", json=body, headers=ip())


def codes(quote: dict) -> list[str]:
    return [p["code"] for p in quote["problems"]]


# --- Cálculo puro ----------------------------------------------------------------------


def cfg(**changes) -> DeliveryPricing:
    values = {k: v for k, v in BASE.items() if k not in ("store", "zones", "night_from", "night_to", "mode")}
    return DeliveryPricing(**{**values, **changes})


def test_formula_y_partes_suman_el_total():
    zone = dp.ZoneRule(name="Loma", kind="dead_zone", surcharge_usd_cents=100, return_pct=50)
    c = cfg(cost_per_min_usd_cents=3, commercial_subsidy_usd_cents=30)
    b = dp.price(c, 5.0, 12, zone, 1.25, 20, 10)
    # base 150 + 3 km × 50 + 12 min × 3 + (100 + 5 km × 50 × 50 %) = 561 × 1,55 = 869,55 → 870 − 30
    assert (b.base_usd_cents, b.distance_usd_cents, b.time_usd_cents, b.zone_usd_cents) == (150, 150, 36, 225)
    assert b.fee_usd_cents == 840
    parts = b.base_usd_cents + b.distance_usd_cents + b.time_usd_cents + b.zone_usd_cents + b.dynamic_usd_cents
    assert parts - b.subsidy_usd_cents + b.minimum_usd_cents == b.fee_usd_cents
    # El subsidio no baja de la tarifa mínima.
    b = dp.price(cfg(commercial_subsidy_usd_cents=500), 1, 5, None, 1, 0, 0)
    assert b.fee_usd_cents == 100 and b.minimum_usd_cents == 450


def test_demanda_sube_suave_y_con_tope():
    values = [dp.surge_multiplier(n, 6, 50) for n in range(0, 80)]
    assert values[6] == 1.0 and values[7] > 1.0 and values[-1] == 1.5
    assert values == sorted(values)


def test_noche_pasa_de_medianoche():
    night = (time(21), time(5))
    assert in_window(time(23), *night) and in_window(time(2), *night) and not in_window(time(12), *night)


def test_poligono_con_hueco():
    ring = [(0, 0), (4, 0), (4, 4), (0, 4), (0, 0)]
    hole = [(1, 1), (3, 1), (3, 3), (1, 3), (1, 1)]
    p = dp.Polygon(type="Polygon", coordinates=[ring, hole])
    assert dp.contains(p, dp.Point(lat=0.5, lng=0.5)) and not dp.contains(p, dp.Point(lat=2, lng=2))


def test_si_falla_el_proveedor_se_estima(monkeypatch):
    calls = []

    async def nothing(*_):
        return None

    class Broken(httpx.AsyncClient):
        async def get(self, url, **_):
            calls.append(url)
            raise httpx.ConnectTimeout("caído")

    monkeypatch.setattr(settings, "routing_api_url", "http://rutas.test")
    monkeypatch.setattr(routing, "_cache_get", nothing)
    monkeypatch.setattr(routing, "_cache_set", nothing)
    monkeypatch.setattr(routing.httpx, "AsyncClient", Broken)
    r = asyncio.run(routing.route(10.44, -66.84, 10.46, -66.84))
    straight = routing.haversine_km(10.44, -66.84, 10.46, -66.84)
    assert calls and r.estimated and r.distance_km == pytest.approx(straight * 1.35, abs=0.01)


def test_ruta_del_proveedor(monkeypatch):
    async def nothing(*_):
        return None

    line = [[-66.84, 10.44], [-66.845, 10.45], [-66.84, 10.46]]

    class Fake(httpx.AsyncClient):
        async def get(self, url, **_):
            body = {"code": "Ok", "routes": [{"distance": 3515.8, "duration": 411.6, "geometry": {"coordinates": line}}]}
            return httpx.Response(200, json=body, request=httpx.Request("GET", url))

    monkeypatch.setattr(settings, "routing_api_url", "http://rutas.test")
    monkeypatch.setattr(routing, "_cache_get", nothing)
    monkeypatch.setattr(routing, "_cache_set", nothing)
    monkeypatch.setattr(routing.httpx, "AsyncClient", Fake)
    r = asyncio.run(routing.route(10.44, -66.84, 10.46, -66.84))
    assert (r.distance_km, r.duration_min, r.estimated) == (3.52, 7, False)
    assert r.geometry == {"type": "LineString", "coordinates": line}


# --- Por la API --------------------------------------------------------------------------


def test_ruta_corta_paga_solo_la_base(gps):
    q = cotizar(CERCA)
    d = q["delivery"]
    assert q["problems"] == [] and d["distance_km"] < 2 and d["estimated"]
    assert d["breakdown"]["distance_usd_cents"] == 0 and d["fee_usd_cents"] == q["delivery_fee_usd_cents"] == 150
    assert d["route"]["type"] == "LineString" and len(d["h3_dest"]) == 15
    assert store()["store"]["gps"]["radius_km"] == 5


def sin_motorizados() -> None:
    """Los de una corrida anterior cuentan como activos dos minutos y bajarían el recargo por demanda."""

    async def work(s) -> None:
        tid = (await s.execute(select(Tenant.id).where(Tenant.slug == SLUG))).scalar_one()
        await events.redis().delete(f"riders:{tid}")
        await events.redis().aclose()
        events._redis = None

    db(work)


def test_ruta_larga_con_poligono_demanda_y_bcv(gps):
    sin_motorizados()
    loma = cuadro("Loma", "surcharge", LEJOS, surcharge_usd_cents=120)
    gps(surge_enabled=True, surge_from_orders=2, rain_active=True, zones={"type": "FeatureCollection", "features": [loma]})
    calm = cotizar(LEJOS)["delivery"]
    assert calm["breakdown"]["surge_multiplier"] == 1.0
    made = []
    try:
        for _ in range(5):
            r = pedir(LEJOS, cotizar(LEJOS)["delivery"]["token"])
            assert r.status_code == 201, r.text
            made.append(uuid.UUID(r.json()["id"]))
        q = cotizar(LEJOS)
        d, b = q["delivery"], q["delivery"]["breakdown"]
        assert d["distance_km"] == pytest.approx(3.72, abs=0.02)
        assert b["surge_multiplier"] > 1 and b["zone_name"] == "Loma" and b["zone_usd_cents"] == 120
        subtotal = 150 + b["distance_usd_cents"] + 120
        factor = Decimal(str(b["surge_multiplier"])) + Decimal("0.2")
        assert abs(d["fee_usd_cents"] - subtotal * factor) <= Decimal("0.5")
        assert d["fee_usd_cents"] > calm["fee_usd_cents"]
        assert d["fee_bs_cents"] == usd_to_bs_cents(d["fee_usd_cents"], Decimal(q["rate"]))
        assert q["total_bs_cents"] == usd_to_bs_cents(q["total_usd_cents"], Decimal(q["rate"]))
        # Programado para otro momento: sin la demanda ni la lluvia de ahora.
        slot = next(s["start"] for s in client().get(f"{STORE}/slots").json() if s["available"])
        assert cotizar(LEJOS, scheduled_for=slot)["delivery"]["breakdown"]["factor"] == 1.0
    finally:
        borrar(made)


def borrar(ids: list[uuid.UUID]) -> None:
    async def work(s) -> None:
        await s.execute(delete(Order).where(Order.id.in_(ids)))
        tid = (await s.execute(select(Tenant.id).where(Tenant.slug == SLUG))).scalar_one()
        await s.execute(delete(Customer).where(Customer.tenant_id == tid, Customer.name == "Cliente Mapa"))

    db(work)


def test_sin_cobertura_por_poligono_o_por_distancia(gps):
    gps(zones={"type": "FeatureCollection", "features": [cuadro("Barranco", "blocked", CERCA)]})
    for p in (CERCA, {"lat": 10.52, "lng": -66.838}):
        q = cotizar(p)
        assert codes(q) == ["out_of_coverage"] and q["delivery"] is None and q["delivery_fee_usd_cents"] == 0
    assert pedir(CERCA, None).status_code == 409


def test_el_pedido_exige_la_cotizacion_firmada(gps):
    d = cotizar(LEJOS)["delivery"]
    claims = jwt.decode(d["token"], options={"verify_signature": False})
    forged = jwt.encode({**claims, "b": {**claims["b"], "fee_usd_cents": 1}}, "otra-clave-de-32-caracteres-larga", algorithm="HS256")
    old = {**claims, "exp": datetime.now(UTC) - timedelta(seconds=1)}
    expired = jwt.encode(old, settings.jwt_secret, algorithm="HS256")
    for pin, token in ((LEJOS, None), (LEJOS, forged), (LEJOS, expired), (CERCA, d["token"])):
        r = pedir(pin, token)
        assert r.status_code == 409 and r.json()["detail"]["problems"][0]["code"] == "delivery_quote_expired", r.text
    # De otra tienda tampoco sirve.
    assert dp.verify(d["token"], uuid.uuid4(), dp.Point(**LEJOS), None) is None

    # Lo que el cliente vio es lo que paga, aunque la tienda cambie la tarifa en esos minutos.
    gps(base_fee_usd_cents=900)
    r = pedir(LEJOS, d["token"])
    assert r.status_code == 201, r.text
    try:
        order = r.json()
        assert order["delivery_fee_usd_cents"] == d["fee_usd_cents"]
        assert order["map"]["dropoff"] == LEJOS and order["map"]["driver"] is None
        assert "google.com/maps" in order["whatsapp_url"] and "None" not in order["whatsapp_url"]
        assert order["zone_name"] == "3,7 km"
    finally:
        borrar([uuid.UUID(r.json()["id"])])


def test_por_zona_sigue_igual_con_gps_activo(gps):
    zone = store()["store"]["zones"][0]
    r = client().post(f"{STORE}/quote", json={**draft(CERCA), "dropoff": None, "zone_id": zone["id"]})
    assert r.json()["delivery"] is None and r.json()["delivery_fee_usd_cents"] == zone["fee_usd_cents"]


def test_en_arranque_el_pin_no_cuenta(gps, plan, boss):  # noqa: F811
    plan("esencial")
    assert store()["store"]["gps"] is None
    assert codes(cotizar(CERCA)) == ["zone_required"]
    r = boss.put(PRICING, json=BASE)
    assert r.status_code == 403 and "Crece" in r.json()["detail"]
    plan("pro")  # para que el fixture pueda devolver la configuración


def test_ajustes_validan_y_solo_los_cambia_quien_puede(gps, boss):  # noqa: F811
    assert boss.put(PRICING, json={**BASE, "store": None}).status_code == 422
    broken = cuadro("Abierta", "blocked", CERCA)
    broken["geometry"]["coordinates"][0].pop()
    assert boss.put(PRICING, json={**BASE, "zones": {"type": "FeatureCollection", "features": [broken]}}).status_code == 422
    for who in ("cocina@laesquina.test", "caja@laesquina.test"):
        assert login(who).get("/api/panel/laesquina/settings/delivery/pricing").status_code == 403
        assert login(who).get(PRICING).status_code == 404
    # La vista previa usa lo que hay en pantalla sin guardarlo.
    r = boss.post(f"{DELIVERY}/preview", json={"config": {**BASE, "base_fee_usd_cents": 700}, "dropoff": CERCA})
    assert r.status_code == 200 and r.json()["fee_usd_cents"] == 700 and r.json()["fee_bs_cents"] > 0
    assert cotizar(CERCA)["delivery"]["fee_usd_cents"] == 150
    cells = boss.get(f"{DELIVERY}/demand", params={**LOCAL, "radius_km": 5}).json()["features"]
    assert len(cells) >= 127 and all(len(c["geometry"]["coordinates"][0]) in (6, 7) for c in cells)


def pulso(lat: float, lng: float, ago: float = 0, **extra) -> dict:
    now = datetime.now(UTC)
    point = {"lat": lat, "lng": lng, "accuracy": 10, "recorded_at": (now - timedelta(seconds=ago)).isoformat(), **extra}
    return {"sent_at": now.isoformat(), "points": [point]}


def test_la_moto_se_ve_solo_en_camino(gps, boss):  # noqa: F811
    order_id = pedir(CERCA, cotizar(CERCA)["delivery"]["token"]).json()["id"]
    try:
        panel = f"{PANEL}/orders/{order_id}"
        token = boss.post(f"{panel}/driver-link").json()["path"].split("#")[1]
        moto = client()
        moto.headers["X-Driver-Token"] = token
        api = f"/api/rider/orders/{order_id}"
        view = moto.get("/api/rider/active").json()["orders"][0]
        assert view["address"] == "Casa de prueba" and view["map"]["dropoff"] == CERCA
        # Antes de salir la ve el comercio, pero no el cliente.
        assert moto.post(f"{api}/telemetry", json=pulso(10.4405, -66.838)).json()["accepted"] == 1
        assert client().get(f"{STORE}/orders/{order_id}").json()["map"]["driver"] is None
        assert client().get("/api/rider/active").status_code == 401
        # El enlace de la moto no abre el panel ni sirve como cotización.
        assert client().get(f"{PANEL}/orders", cookies={"cf_session": token}).status_code == 401
        assert dp.verify(token, uuid.uuid4(), dp.Point(**CERCA), None) is None

        for s in ("preparing", "ready", "on_the_way"):
            assert boss.patch(panel, json={"status": s}).status_code == 200
        assert moto.post(f"{api}/telemetry", json=pulso(10.441, -66.838, heading=5)).json()["accepted"] == 1
        seen = client().get(f"{STORE}/orders/{order_id}").json()["map"]["driver"]
        assert (seen["lat"], seen["lng"], seen["heading"]) == (10.441, -66.838, 5)

        # El simulador recorre la ruta hasta la puerta del cliente.
        r = client().post("/api/dev/delivery/ride", json={"order_id": order_id, "seconds": 2})
        assert r.status_code == 202, r.text
        clock.sleep(3.5)
        seen = client().get(f"{STORE}/orders/{order_id}").json()["map"]["driver"]
        assert (seen["lat"], seen["lng"]) == pytest.approx((CERCA["lat"], CERCA["lng"]), abs=1e-5)

        assert boss.patch(panel, json={"status": "delivered"}).status_code == 200
        assert client().get(f"{STORE}/orders/{order_id}").json()["map"] is None
        assert moto.post(f"{api}/telemetry", json=pulso(10.441, -66.838)).status_code == 410

        async def forgotten(s) -> None:
            o = await s.get(Order, uuid.UUID(order_id))
            assert o.driver_lat is None and o.driver_updated_at is None

        db(forgotten)
    finally:
        borrar([uuid.UUID(order_id)])
