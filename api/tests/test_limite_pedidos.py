"""Límite de pedidos: frena a un bot sin molestar a clientes que comparten conexión."""

import random
from concurrent.futures import ThreadPoolExecutor

import pytest

from app.config import settings
from app.order_limits import network

from .conftest import client, login

STORE = "/api/public/stores/laesquina"


def phone() -> str:
    return f"0412-{random.randint(0, 9_999_999):07d}"


def ip() -> str:
    return ".".join(["100", *(str(random.randint(1, 254)) for _ in range(3))])


@pytest.fixture(scope="module")
def items() -> list[dict]:
    c = client()
    data = c.get(STORE).json()
    if not data["store"]["is_open"]:
        pytest.skip("La Esquina está cerrada (abre de 7:00 a 23:00)")
    p = next(p for cat in data["categories"] for p in cat["products"] if p["is_available"] and not p["has_options"])
    return [{"product_id": p["id"], "quantity": 6, "option_ids": []}]


def order(items, tel: str, addr: str, **extra):
    body = {"fulfillment": "pickup", "items": items, "customer": {"name": "Cliente Límite", "phone": tel},
            "payment_method": "efectivo_usd", "send_via": "whatsapp", **extra}
    return client().post(f"{STORE}/orders", json=body, headers={"CF-Connecting-IP": addr})


def test_tres_sin_atender_por_telefono_y_se_libera_al_atender(items, owner):
    tel = phone()
    created = [order(items, tel, ip()) for _ in range(3)]
    assert [r.status_code for r in created] == [201, 201, 201]
    blocked = order(items, tel, ip())  # cambiar de conexión no ayuda
    assert blocked.status_code == 429 and "esperando respuesta" in blocked.json()["detail"]
    assert order(items, tel.replace("-", " "), ip()).status_code == 429  # ni escribirlo distinto
    assert order(items, phone(), ip()).status_code == 201  # los demás siguen pidiendo

    r = owner.patch(f"/api/panel/laesquina/orders/{created[0].json()['id']}", json={"status": "preparing"})
    assert r.status_code == 200, r.text
    assert order(items, tel, ip()).status_code == 201


def test_cinco_por_hora_aunque_los_cancelen(items, owner):
    tel = phone()
    for _ in range(settings.orders_per_phone_hour):
        r = order(items, tel, ip())
        assert r.status_code == 201, r.text
        owner.patch(f"/api/panel/laesquina/orders/{r.json()['id']}", json={"status": "cancelled"})
    last = order(items, tel, ip())
    assert last.status_code == 429 and "última hora" in last.json()["detail"]


def test_un_bot_que_cambia_de_telefono_se_frena_por_conexion(items):
    addr = ip()
    with ThreadPoolExecutor(8) as pool:
        got = list(pool.map(lambda _: order(items, phone(), addr).status_code, range(25)))
    assert got.count(201) == settings.orders_per_ip_10min and got.count(429) == 25 - settings.orders_per_ip_10min, got


def test_diez_clientes_de_la_misma_conexion_piden_sin_problema(items):
    addr = ip()
    assert [order(items, phone(), addr).status_code for _ in range(10)] == [201] * 10


def test_un_pedido_con_errores_no_gasta_intentos(items):
    addr, tel = ip(), phone()
    for _ in range(15):
        assert order(items, tel, addr, coupon_code="NOEXISTE").status_code == 409
    assert order(items, tel, addr).status_code == 201


def test_la_caja_no_tiene_limite(items):
    caja, tel = login("caja@laesquina.test"), phone()
    body = {"fulfillment": "pickup", "items": items, "customer": {"name": "Mostrador", "phone": tel},
            "payment_method": "efectivo_usd"}
    got = [caja.post("/api/panel/laesquina/orders", json=body).status_code for _ in range(7)]
    assert got == [201] * 7


def test_ipv6_cuenta_por_red():
    assert network("2001:db8:1:2:aaaa::1") == network("2001:db8:1:2:bbbb::9") != network("2001:db8:1:3::1")
    assert network("::ffff:200.1.2.3") == "200.1.2.3" == network("200.1.2.3")
