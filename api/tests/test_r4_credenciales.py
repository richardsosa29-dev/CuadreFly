"""«Mi tienda» → R4 Conecta: quién la cambia, qué se guarda, qué se muestra y cuándo se puede cobrar."""

import asyncio
import hmac
import json
import uuid
from datetime import UTC, date, datetime, timedelta

import httpx
import pytest
from sqlalchemy import delete, select, update

from app.crypto import decrypt
from app.models import AuditEvent, Order, R4Credentials, Tenant
from app.r4 import adapter
from app.routers.r4_settings import R4In

from .conftest import PASSWORD, client, login
from .test_planes import PANEL, SLUG, STORE, _tenant_id, boss, db, plan  # noqa: F401

R4 = f"{PANEL}/settings/r4"
DATOS = {"password": PASSWORD, "commerce_token": "token-de-prueba-que-no-es-real", "commerce_phone": "0412-555-1234", "rif": "j401234567"}


@pytest.fixture
def tienda(plan, boss):  # noqa: F811
    """Brasa y Pan en Crece y sin R4; al final queda como estaba."""
    before: dict = {}

    async def clear(s) -> None:
        t = (await s.execute(select(Tenant).where(Tenant.slug == SLUG))).scalar_one()
        before.setdefault("rif", t.rif)
        t.rif, t.payment_mode = before["rif"], "whatsapp"
        await s.execute(delete(R4Credentials).where(R4Credentials.tenant_id == t.id))
        # Pedidos de otras pruebas que aún esperan su pago: aquí impedirían desconectar.
        waiting = (Order.tenant_id == t.id, Order.status == "pending_payment")
        await s.execute(update(Order).where(*waiting).values(rate_locked_until=datetime.now(UTC) - timedelta(hours=1)))

    db(clear)
    plan("pro")
    yield boss
    db(clear)


def guardada() -> dict:
    out: dict = {}

    async def read(s) -> None:
        c = (await s.execute(select(R4Credentials).where(R4Credentials.tenant_id == await _tenant_id(s)))).scalar_one()
        out.update(commerce=c.commerce_token_enc, uuid=c.uuid_token_enc, phone=c.commerce_phone, env=c.environment)

    db(read)
    return out


def test_conectar_cobrar_y_desconectar(tienda):
    assert not tienda.get(R4).json()["connected"]
    assert tienda.patch(f"{R4}/online", json={"online": True}).status_code == 409
    r = tienda.put(R4, json=DATOS)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["connected"] and not body["online"] and body["rif"] == "J-40123456-7" and body["commerce_phone"] == "0412-555-1234"
    assert [u.rsplit("/", 1)[1] for u in body["urls"]] == ["R4consulta", "R4notifica", "SIMF"]
    # En la demo el token escrito no se guarda; en ningún caso vuelve a salir.
    saved = guardada()
    assert "token-de-prueba" not in r.text and DATOS["commerce_token"] not in (saved["commerce"], decrypt(saved["commerce"]))
    assert tienda.post(f"{R4}/test").json()["ok"]

    assert tienda.patch(f"{R4}/online", json={"online": True}).json()["online"]
    assert client().get(STORE).json()["store"]["online_payment"]
    # Cambiar solo el teléfono conserva los dos tokens y el cobro encendido.
    r = tienda.put(R4, json={**DATOS, "commerce_token": None, "commerce_phone": "0414-000-1111"})
    assert r.json()["online"] and guardada()["commerce"] == saved["commerce"] and guardada()["uuid"] == saved["uuid"]

    assert tienda.post(f"{R4}/disconnect", json={"password": "otra"}).status_code == 403
    assert not tienda.post(f"{R4}/disconnect", json={"password": PASSWORD}).json()["connected"]
    assert not client().get(STORE).json()["store"]["online_payment"]


def test_el_token_de_avisos_es_el_que_reconoce_la_app(tienda):
    tienda.put(R4, json=DATOS)
    assert tienda.post(f"{R4}/notice-token", json={"password": "otra"}).status_code == 403
    r = tienda.post(f"{R4}/notice-token", json={"password": PASSWORD})
    old = r.json()["token"]
    assert r.headers["Cache-Control"] == "no-store" and uuid.UUID(old)
    aviso = {"IdCliente": "13536734", "Monto": "1.00", "TelefonoComercio": "04125551234"}

    def avisa(token: str) -> int:
        return client().post("/R4consulta", json=aviso, headers={"Authorization": token}).status_code

    assert tienda.get(R4).json()["last_event_at"] is None
    assert avisa(old) == 200
    assert tienda.get(R4).json()["last_event_at"]
    tienda.patch(f"{R4}/online", json={"online": True})

    new = tienda.post(f"{R4}/notice-token", json={"password": PASSWORD, "renew": True}).json()["token"]
    assert new != old and avisa(old) == 401
    after = tienda.get(R4).json()
    assert not after["online"] and after["last_event_at"] is None  # hasta que R4 use el nuevo
    assert avisa(new) == 200


def test_quien_puede(tienda, plan, admin):  # noqa: F811
    assert tienda.put(R4, json={**DATOS, "password": "otra"}).status_code == 403
    assert admin.get(R4).status_code == 200 and not admin.get(R4).json()["can_edit"]
    assert admin.put(R4, json=DATOS).status_code == 403
    assert login("caja@laesquina.test").get("/api/panel/laesquina/settings/r4").status_code == 403
    assert login("dueno@laesquina.test").put(R4, json=DATOS).status_code == 404
    plan("esencial")
    assert tienda.put(R4, json=DATOS).status_code == 403
    plan("pro")


@pytest.mark.parametrize("bad", [{"commerce_token": "corto"}, {"commerce_phone": "0212-555-1234"}, {"rif": "J-123"}])
def test_datos_mal_escritos(bad):
    with pytest.raises(ValueError):
        R4In(**{**DATOS, **bad})


def test_no_se_desconecta_con_alguien_pagando(tienda):
    tienda.put(R4, json=DATOS)
    oid = uuid.uuid4()

    async def paying(s) -> None:
        s.add(
            Order(
                id=oid, tenant_id=await _tenant_id(s), number=990_001, channel="web", fulfillment="pickup", status="pending_payment",
                customer_name="Cliente", customer_phone="584120000000", payment_method="pago_movil", subtotal_usd_cents=100,
                total_usd_cents=100, total_bs_cents=9000, rate=90, rate_locked_until=datetime.now(UTC) + timedelta(minutes=5),
            )
        )  # fmt: skip

    db(paying)
    try:
        assert tienda.post(f"{R4}/disconnect", json={"password": PASSWORD}).status_code == 409
        # Con el cobro apagado, quien ya estaba pagando sigue viendo a dónde pagar.
        assert client().get(f"{STORE}/orders/{oid}").json()["payment"]["commerce_phone"] == "0412-555-1234"
        db(lambda s: s.execute(update(Order).where(Order.id == oid).values(rate_locked_until=datetime.now(UTC) - timedelta(hours=1))))
        assert tienda.post(f"{R4}/disconnect", json={"password": PASSWORD}).status_code == 200
    finally:
        db(lambda s: s.execute(delete(Order).where(Order.id == oid)))


def test_la_auditoria_no_guarda_secretos(tienda):
    tienda.put(R4, json=DATOS)
    token = tienda.post(f"{R4}/notice-token", json={"password": PASSWORD}).json()["token"]

    async def check(s) -> None:
        rows = (await s.execute(select(AuditEvent).where(AuditEvent.tenant_id == await _tenant_id(s), AuditEvent.action.like("r4.%")))).scalars().all()
        seen = str([(x.action, x.data) for x in rows])
        assert "r4.saved" in seen and token not in seen and DATOS["commerce_token"] not in seen

    db(check)


@pytest.mark.parametrize(
    ("status", "answer", "ok", "says"),
    [
        (200, {"code": "00", "fechavalor": "2026-09-02", "tipocambio": 36.5}, True, "funciona"),
        (200, {"code": "15", "message": "Llave Errónea"}, False, "token Commerce"),
        (200, {"code": "30", "message": "HTTP 401"}, False, "IP"),
        (503, {}, False, "503"),
    ],
)
def test_la_prueba_pregunta_la_tasa_como_en_la_guia(monkeypatch, status, answer, ok, says):
    seen: list[httpx.Request] = []

    def bank(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(status, json=answer)

    real = httpx.AsyncClient
    monkeypatch.setattr(adapter.httpx, "AsyncClient", lambda **k: real(**k, transport=httpx.MockTransport(bank)))
    got = asyncio.run(adapter.R4Adapter("llave").check_connection(date(2026, 9, 2)))
    assert got[0] is ok and says in got[1]
    assert seen[0].url.path == "/MBbcv" and json.loads(seen[0].content) == {"Moneda": "USD", "Fechavalor": "2026-09-02"}
    assert seen[0].headers["Authorization"] == hmac.new(b"llave", b"2026-09-02USD", "sha256").hexdigest()
