"""Modo motorizado: quién entra a qué, enlace de un pedido, GPS, etapas, código y cobro en la puerta."""

import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import jwt
import pytest
from sqlalchemy import select

from app import events, tracking
from app.config import settings
from app.models import Order, Tenant

from .conftest import client, login, unique_email
from .test_delivery_geolocalizacion import CERCA, LEJOS, borrar, cotizar, gps, pedir, pulso  # noqa: F401
from .test_planes import DELIVERY, PANEL, STORE, boss, db, growing, plan  # noqa: F401



def link(token: str):
    c = client()
    c.headers["X-Driver-Token"] = token
    return c


def nuevo_motorizado(boss) -> SimpleNamespace:  # noqa: F811
    email = unique_email("moto")
    r = boss.post(f"{PANEL}/team", json={"email": email, "full_name": "Moto Prueba", "role": "rider"})
    assert r.status_code == 201, r.text
    session = client()
    assert session.post("/api/auth/login", json={"email": email, "password": r.json()["temp_password"]}).status_code == 200
    user = next(x for x in boss.get(f"{PANEL}/riders").json() if x["name"] == "Moto Prueba")
    return SimpleNamespace(api=session, member=r.json()["member"]["id"], user_id=user["user_id"], email=email)


@pytest.fixture
def moto(growing, boss):  # noqa: F811
    m = nuevo_motorizado(boss)
    yield m
    boss.delete(f"{PANEL}/team/{m.member}")


@pytest.fixture
def pedido(gps, boss):  # noqa: F811
    """Crea pedidos listos para salir y los borra al final."""
    made: list[str] = []

    def make(p: dict = CERCA, status: str = "ready", **extra) -> str:
        r = pedir(p, cotizar(p)["delivery"]["token"], **extra)
        assert r.status_code == 201, r.text
        oid = r.json()["id"]
        made.append(oid)
        for s in ("preparing", "ready", "on_the_way"):
            if status == "new":
                break
            assert boss.patch(f"{PANEL}/orders/{oid}", json={"status": s}).status_code == 200
            if s == status:
                break
        return oid

    yield make
    borrar([uuid.UUID(x) for x in made])


def token_de(boss, oid: str) -> str:  # noqa: F811
    r = boss.post(f"{PANEL}/orders/{oid}/driver-link")
    assert r.status_code == 200, r.text
    return r.json()["path"].split("#")[1]


def paso(who, oid: str, status: str, **extra):
    return who.post(f"/api/rider/orders/{oid}/status", json={"status": status, **extra})


def ver(oid: str) -> dict:
    return client().get(f"{STORE}/orders/{oid}").json()


# --- Permisos ---------------------------------------------------------------------------


def test_el_motorizado_no_entra_a_nada_del_panel(pedido, moto):
    oid = pedido()
    pid = str(uuid.uuid4())
    calls = [
        ("GET", "plan"), ("GET", "menu"), ("GET", "orders"), ("GET", "payments"), ("GET", "summary"), ("GET", "team"),
        ("GET", "riders"), ("GET", "catalog"), ("GET", "settings/delivery"), ("GET", "settings/delivery/pricing"),
        ("GET", "settings/identity"), ("GET", "settings/domain"), ("POST", "live-ticket"),
        ("PATCH", f"orders/{oid}"), ("PATCH", f"products/{pid}"), ("POST", f"orders/{oid}/driver-link"),
        ("DELETE", f"orders/{oid}/driver-link"), ("POST", f"orders/{oid}/rider"),
    ]  # fmt: skip
    for method, path in calls:
        body = {"status": "cancelled"} if method == "PATCH" and "orders" in path else {}
        r = moto.api.request(method, f"{PANEL}/{path}", json=body if method != "GET" else None)
        assert r.status_code == 404, f"{method} {path}: {r.status_code} {r.text}"
    assert ver(oid)["status"] == "ready"


def test_ve_solo_sus_entregas(pedido, moto, boss):  # noqa: F811
    mine, other = pedido(), pedido()
    assert moto.api.get("/api/rider/active").json() == {"rider_name": "Moto Prueba", "orders": []}
    assert moto.api.post(f"/api/rider/orders/{mine}/telemetry", json=pulso(10.441, -66.838)).status_code == 404

    r = boss.post(f"{PANEL}/orders/{mine}/rider", json={"user_id": moto.user_id})
    assert r.status_code == 204, r.text
    seen = moto.api.get("/api/rider/active").json()["orders"]
    assert [o["id"] for o in seen] == [mine]
    # Lo necesario para entregar y nada de las cuentas de la tienda.
    assert seen[0]["customer_whatsapp"].startswith("58") and seen[0]["ready"]
    assert not {"rate", "subtotal_usd_cents", "payer_cedula", "coupon_code", "delivery_pin"} & seen[0].keys()
    assert paso(moto.api, other, "on_the_way").status_code == 404
    card = next(o for o in boss.get(f"{PANEL}/orders").json() if o["id"] == mine)
    assert card["rider_name"] == "Moto Prueba"
    # Sin la cabecera que exige el panel, otra página no puede actuar con su sesión.
    bare = moto.api.request("POST", f"/api/rider/orders/{mine}/status", json={"status": "at_store"}, headers={"X-Requested-With": ""})
    assert bare.status_code == 403

    # Al salir del equipo suelta sus entregas y deja de verlas.
    assert boss.delete(f"{PANEL}/team/{moto.member}").status_code == 204
    assert moto.api.get("/api/rider/active").status_code == 401
    card = next(o for o in boss.get(f"{PANEL}/orders").json() if o["id"] == mine)
    assert card["rider_id"] is None


def test_solo_se_asigna_a_motorizados_y_lo_hace_la_caja(pedido, boss):  # noqa: F811
    oid = pedido()
    assert boss.post(f"{PANEL}/orders/{oid}/rider", json={"user_id": str(uuid.uuid4())}).status_code == 404
    esquina = "/api/panel/laesquina"
    caja, cocina = login("caja@laesquina.test"), login("cocina@laesquina.test")
    assert any(r["name"] == "Motorizado La Esquina" for r in caja.get(f"{esquina}/riders").json())
    assert cocina.get(f"{esquina}/riders").status_code == 403
    assert cocina.post(f"{esquina}/orders/{oid}/driver-link").status_code == 403
    # Un pedido de otra tienda no existe para esta caja.
    assert caja.post(f"{esquina}/orders/{oid}/rider", json={"user_id": None}).status_code == 404


def test_en_arranque_no_hay_motorizados(pedido, plan, boss):  # noqa: F811
    oid = pedido()
    plan("esencial")
    r = boss.post(f"{PANEL}/team", json={"email": unique_email(), "full_name": "Moto", "role": "rider"})
    assert r.status_code == 403 and "Crece" in r.json()["detail"]
    assert "rider" not in boss.get(f"{PANEL}/team").json()["assignable_roles"]
    assert boss.post(f"{PANEL}/orders/{oid}/driver-link").status_code == 403
    plan("pro")


# --- Enlace -----------------------------------------------------------------------------


def test_el_enlace_solo_abre_su_pedido_y_se_puede_anular(pedido, moto, boss):  # noqa: F811
    oid, other = pedido(), pedido()
    token = token_de(boss, oid)
    who = link(token)
    assert [o["id"] for o in who.get("/api/rider/active").json()["orders"]] == [oid]
    assert paso(who, other, "on_the_way").status_code == 404
    assert who.post(f"/api/rider/orders/{other}/telemetry", json=pulso(10.441, -66.838)).status_code == 404

    claims = jwt.decode(token, options={"verify_signature": False})
    old = jwt.encode({**claims, "exp": datetime.now(UTC) - timedelta(seconds=1)}, settings.jwt_secret, algorithm="HS256")
    forged = jwt.encode({**claims, "oid": other}, "otra-clave-de-32-caracteres-larga", algorithm="HS256")
    for bad in (old, forged, "basura"):
        assert link(bad).get("/api/rider/active").status_code == 401

    # Abrir de nuevo la ventana no rompe el enlace que ya se mandó; anularlo o reasignar, sí.
    again = token_de(boss, oid)
    assert who.get("/api/rider/active").status_code == 200
    fresh = boss.delete(f"{PANEL}/orders/{oid}/driver-link").json()["path"].split("#")[1]
    assert who.get("/api/rider/active").status_code == link(again).get("/api/rider/active").status_code == 401
    assert link(fresh).get("/api/rider/active").status_code == 200
    boss.post(f"{PANEL}/orders/{oid}/rider", json={"user_id": moto.user_id})
    assert link(fresh).get("/api/rider/active").status_code == 401

    # Al entregar vence solo.
    last = link(token_de(boss, oid))
    assert paso(last, oid, "on_the_way").status_code == 200
    assert paso(last, oid, "delivered").status_code == 200
    assert last.get("/api/rider/active").status_code == 410
    assert paso(last, oid, "arriving").status_code == 410


# --- Etapas -------------------------------------------------------------------------------


def test_etapas_de_la_entrega(pedido, boss):  # noqa: F811
    oid = pedido(status="preparing")
    who = link(token_de(boss, oid))
    assert paso(who, oid, "delivered").status_code == 409
    assert paso(who, oid, "at_store").json() == {"status": "preparing", "stage": "at_store"}
    r = paso(who, oid, "on_the_way")
    assert r.status_code == 409 and "listo" in r.json()["detail"]
    assert boss.patch(f"{PANEL}/orders/{oid}", json={"status": "ready"}).status_code == 200
    assert paso(who, oid, "picked_up").json()["status"] == "ready"
    assert paso(who, oid, "on_the_way").json() == {"status": "on_the_way", "stage": "on_the_way"}
    assert paso(who, oid, "on_the_way").status_code == 200  # reenvío: no falla ni repite
    assert paso(who, oid, "at_store").status_code == 409  # no se retrocede
    assert paso(who, oid, "arriving").status_code == 200
    assert (ver(oid)["status"], ver(oid)["delivery_stage"]) == ("on_the_way", "arriving")
    assert paso(who, oid, "delivered", note="Lo recibió la vecina").status_code == 200
    assert ver(oid)["status"] == "delivered"
    card = next(o for o in boss.get(f"{PANEL}/orders").json() if o["id"] == oid)
    assert card["delivery_note"] == "Lo recibió la vecina" and card["driver"] is None


def test_codigo_de_entrega(pedido, boss):  # noqa: F811
    before = boss.get(DELIVERY).json()
    try:
        assert boss.put(DELIVERY, json={**before, "delivery_pin_enabled": True}).status_code == 200
        first, second = pedido(status="on_the_way"), pedido(status="on_the_way")
    finally:
        boss.put(DELIVERY, json=before)
    pin = ver(first)["delivery_pin"]
    assert len(pin) == 4 and pin.isdigit()
    who = link(token_de(boss, first))
    view = who.get("/api/rider/active")
    assert view.json()["orders"][0]["needs_pin"] and f'"{pin}"' not in view.text
    assert paso(who, first, "delivered").status_code == 422
    wrong = f"{(int(pin) + 1) % 10000:04d}"
    assert paso(who, first, "delivered", pin=wrong).status_code == 422
    assert paso(who, first, "delivered", pin=pin).status_code == 200
    assert ver(first)["delivery_pin"] is None

    # Cinco intentos y se cierra: ni el correcto sirve, pero la caja sí puede terminar el pedido.
    pin = ver(second)["delivery_pin"]
    wrong = f"{(int(pin) + 1) % 10000:04d}"
    who = link(token_de(boss, second))
    assert [paso(who, second, "delivered", pin=wrong).status_code for _ in range(5)] == [422] * 5
    assert paso(who, second, "delivered", pin=pin).status_code == 403
    assert boss.patch(f"{PANEL}/orders/{second}", json={"status": "delivered"}).status_code == 200


# --- Cobro en la puerta ---------------------------------------------------------------------


def cobro(boss, oid: str) -> dict:  # noqa: F811
    return link(token_de(boss, oid)).get("/api/rider/active").json()["orders"][0]["charge"]


def test_que_se_cobra_en_la_puerta(pedido, boss):  # noqa: F811
    d = cotizar(CERCA)
    r = pedir(CERCA, d["delivery"]["token"], cash_tendered_cents=1)
    assert r.status_code == 409 and r.json()["detail"]["problems"][0]["code"] == "cash_short"

    oid = pedido(cash_tendered_cents=1_000_00)
    c, order = cobro(boss, oid), ver(oid)
    assert c["kind"] == "collect" and c["currency"] == "usd"
    assert c["change_usd_cents"] == 1_000_00 - order["total_usd_cents"] and c["change_bs_cents"] > 0
    assert "vuelto" in order["whatsapp_url"]

    async def set_(s, **values) -> None:
        o = await s.get(Order, uuid.UUID(oid))
        for k, v in values.items():
            setattr(o, k, v)
        await s.commit()

    # Zelle o Pago Móvil por WhatsApp: nadie lo verificó, así que no dice «pagado».
    db(lambda s: set_(s, payment_method="zelle", cash_tendered_cents=None))
    assert cobro(boss, oid)["kind"] == "ask"
    db(lambda s: set_(s, payment_method="pago_movil", paid_at=datetime.now(UTC)))
    assert cobro(boss, oid)["kind"] == "paid"


# --- GPS --------------------------------------------------------------------------------------


def test_gps_por_lotes_y_sin_saltos(pedido, boss):  # noqa: F811
    oid = pedido(status="on_the_way")
    who = link(token_de(boss, oid))
    url = f"/api/rider/orders/{oid}/telemetry"

    def lote(*points, offset: int = 0) -> dict:
        now = datetime.now(UTC) + timedelta(seconds=offset)
        out = [
            {"lat": lat, "lng": -66.838, "accuracy": acc, "recorded_at": (now - timedelta(seconds=ago)).isoformat()}
            for lat, ago, acc in points
        ]
        return {"sent_at": now.isoformat(), "points": out}

    # Lo guardado sin señal llega desordenado; queda el más nuevo y se descartan el impreciso y el viejo.
    r = who.post(url, json=lote((10.4430, 10, 8), (10.4410, 60, 8), (10.4420, 30, 900), (10.4400, 3000, 8)))
    assert r.json() == {"accepted": 2, "rejected": 2}
    assert ver(oid)["map"]["driver"]["lat"] == 10.443
    # 60 km en segundos no es una moto.
    assert who.post(url, json=lote((11.0, 0, 8))).json() == {"accepted": 0, "rejected": 1}
    assert ver(oid)["map"]["driver"]["lat"] == 10.443
    # Un teléfono con el reloj una hora adelantado se corrige.
    assert who.post(url, json=lote((10.4435, 0, 8), offset=3600)).json()["accepted"] == 1
    seen = datetime.fromisoformat(ver(oid)["map"]["driver"]["updated_at"])
    assert abs((datetime.now(UTC) - seen).total_seconds()) < 10
    assert who.post(url, json={"sent_at": datetime.now(UTC).isoformat(), "points": []}).status_code == 422


def test_con_varios_pedidos_todos_ven_la_moto(pedido, moto, boss):  # noqa: F811
    a, b, waiting = pedido(status="on_the_way"), pedido(status="on_the_way"), pedido()
    for oid in (a, b, waiting):
        boss.post(f"{PANEL}/orders/{oid}/rider", json={"user_id": moto.user_id})
    assert moto.api.post(f"/api/rider/orders/{a}/telemetry", json=pulso(10.441, -66.838)).json()["accepted"] == 1
    assert ver(a)["map"]["driver"]["lat"] == ver(b)["map"]["driver"]["lat"] == 10.441
    assert ver(waiting)["map"]["driver"] is None


def test_mas_motorizados_bajan_el_recargo(gps, pedido, boss):  # noqa: F811
    gps(surge_enabled=True, surge_from_orders=2)

    async def nobody(s) -> None:  # los de pruebas anteriores cuentan como activos durante 2 minutos
        tid = (await s.execute(select(Tenant.id).where(Tenant.slug == "brasaypan"))).scalar_one()
        await events.redis().delete(f"riders:{tid}")
        await events.redis().aclose()
        events._redis = None

    db(nobody)
    orders = [pedido(LEJOS) for _ in range(5)]

    def surge() -> float:
        return cotizar(LEJOS)["delivery"]["breakdown"]["surge_multiplier"]

    alone = surge()
    assert alone > 1
    for i, oid in enumerate(orders[:3]):
        assert link(token_de(boss, oid)).post(
            f"/api/rider/orders/{oid}/telemetry", json=pulso(10.4405 + i / 10000, -66.838)
        ).json()["accepted"] == 1
        # Uno solo no cambia nada; nunca sube.
        assert surge() <= alone and (i > 0 or surge() == alone)
    assert surge() == 1.0


def test_etapa_vacia_no_salta_a_entregado():
    assert "delivered" not in tracking.NEXT_STAGE[None] and tracking.NEXT_STAGE["arriving"] == ("delivered",)
