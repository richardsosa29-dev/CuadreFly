"""Límites por plan: los pone el servidor, y bajar de plan no borra nada.

Usan Brasa y Pan (plan Arranque, sin R4) para no estorbar a las compras de La Esquina que se prueban
a la vez. Cada prueba la deja como estaba.
"""

import asyncio
import uuid

import httpx
import pytest
from sqlalchemy import delete, select, update

from app.crypto import encrypt
from app.db import SessionLocal, engine
from app.models import AuditEvent, Membership, R4Credentials, Tenant, User

from .conftest import client, login

SLUG = "brasaypan"
STORE = f"/api/public/stores/{SLUG}"
PANEL = f"/api/panel/{SLUG}"
DELIVERY = f"{PANEL}/settings/delivery"
ALL_DAY = [{"weekday": d, "opens_at": "00:00", "closes_at": "23:59:59"} for d in range(7)]
ZONES = [{"name": n, "fee_usd_cents": 150, "eta_minutes": 30, "is_active": True} for n in ("Norte", "Centro", "Sur")]


def db(work) -> None:
    async def run() -> None:
        async with SessionLocal() as s:
            await work(s)
            await s.commit()
        await engine.dispose()

    asyncio.run(run())


async def _tenant_id(s) -> uuid.UUID:
    return (await s.execute(select(Tenant.id).where(Tenant.slug == SLUG))).scalar_one()


@pytest.fixture
def boss() -> httpx.Client:
    return login("dueno@brasaypan.test")


@pytest.fixture
def plan(admin):
    def change(value: str) -> None:
        r = admin.patch(f"/api/admin/tenants/{SLUG}", json={"plan": value})
        assert r.status_code == 200 and r.json()["plan"] == value, r.text

    yield change
    change("esencial")


@pytest.fixture
def growing(plan, boss):
    """La tienda en Crece: con R4, tres zonas y abierta todo el día."""
    before = boss.get(DELIVERY).json()

    async def connect(s) -> None:
        tid = await _tenant_id(s)
        s.add(
            R4Credentials(
                tenant_id=tid, commerce_token_enc=encrypt("x"), uuid_token_enc=encrypt("x"), uuid_token_hash=uuid.uuid4().hex,
                commerce_phone="584120000009",
            )
        )
        await s.execute(update(Tenant).where(Tenant.id == tid).values(payment_mode="r4"))

    async def disconnect(s) -> None:
        tid = await _tenant_id(s)
        await s.execute(delete(R4Credentials).where(R4Credentials.tenant_id == tid))
        await s.execute(update(Tenant).where(Tenant.id == tid).values(payment_mode="whatsapp"))

    db(connect)
    try:
        plan("pro")
        r = boss.put(DELIVERY, json={**before, "zones": ZONES, "hours": ALL_DAY})
        assert r.status_code == 200 and len([z for z in r.json()["zones"] if z["is_active"]]) == 3, r.text
        yield r.json()
    finally:
        plan("pro")
        zones = [{k: v for k, v in z.items() if k != "id"} for z in before["zones"]]
        boss.put(DELIVERY, json={**before, "zones": zones})
        db(disconnect)


def store() -> dict:
    return client().get(STORE).json()


def plato() -> str:
    return next(p["id"] for c in store()["categories"] for p in c["products"] if not p["has_options"])


def problems(zone_id: str) -> list[str]:
    items = [{"product_id": plato(), "quantity": 20, "option_ids": []}]
    r = client().post(f"{STORE}/quote", json={"fulfillment": "delivery", "zone_id": zone_id, "items": items})
    assert r.status_code == 200, r.text
    return [p["code"] for p in r.json()["problems"]]


def pay_online() -> httpx.Response:
    return client().post(
        f"{STORE}/orders",
        json={
            "fulfillment": "pickup",
            "items": [{"product_id": plato(), "quantity": 20, "option_ids": []}],
            "customer": {"name": "Cliente Plan", "phone": f"0412-{uuid.uuid4().int % 10**7:07d}", "cedula": "V-12345678"},
            "payment_method": "pago_movil",
            "send_via": "pasarela",
        },
        headers={"CF-Connecting-IP": f"10.7.{uuid.uuid4().int % 250}.{uuid.uuid4().int % 250}"},
    )


def test_bajar_a_arranque_limita_y_volver_a_crece_lo_devuelve(growing, plan, boss):
    first, second, third = store()["store"]["zones"]
    assert store()["store"]["online_payment"] and boss.get(f"{PANEL}/summary").status_code == 200
    assert problems(second["id"]) == []
    paid_before = pay_online()
    assert paid_before.status_code == 201, paid_before.text

    plan("esencial")
    assert boss.get(f"{PANEL}/plan").json() == {"plan": "esencial", "name": "Arranque", "features": []}
    r = boss.get(f"{PANEL}/summary")
    assert r.status_code == 403 and "Crece" in r.json()["detail"]
    assert store()["store"]["online_payment"] is False
    assert [z["id"] for z in store()["store"]["zones"]] == [first["id"]]
    assert problems(first["id"]) == [] and problems(second["id"]) == ["zone_invalid"]
    r = pay_online()
    assert r.status_code == 409 and "Pago Móvil" in str(r.json()["detail"])
    # Los pagos recibidos no se esconden, y quien ya iba a pagar conserva los datos para hacerlo.
    assert boss.get(f"{PANEL}/payments").status_code == 200
    assert client().get(f"{STORE}/orders/{paid_before.json()['id']}").json()["payment"]["commerce_phone"]

    plan("pro")
    assert store()["store"]["online_payment"]
    assert [z["id"] for z in store()["store"]["zones"]] == [first["id"], second["id"], third["id"]]


def test_arranque_pausa_las_zonas_de_mas_al_guardar(growing, plan, boss):
    plan("esencial")
    current = boss.get(DELIVERY).json()
    body = boss.put(DELIVERY, json={**current, "zones": current["zones"][:3]}).json()
    assert [z["name"] for z in body["zones"] if z["is_active"]] == ["Norte"]
    assert any("una tarifa de delivery" in n and "Centro" in n for n in body["notes"])


def test_solo_el_superadmin_cambia_el_plan(boss, admin):
    url = f"/api/admin/tenants/{SLUG}"
    assert boss.patch(url, json={"plan": "completo"}).status_code == 403
    assert admin.patch(url, json={"plan": "gratis"}).status_code == 422
    # Cambiar el estado no toca el plan.
    row = next(t for t in admin.get("/api/admin/tenants").json() if t["slug"] == SLUG)
    assert admin.patch(url, json={"status": row["status"]}).json()["plan"] == row["plan"]


def test_cadena_llega_hasta_cinco_tiendas_por_dueno(admin, plan):
    prefix = f"cadena-{uuid.uuid4().hex[:8]}"

    async def branches(s) -> None:
        owner = (await s.execute(select(User).where(User.email == "dueno@brasaypan.test"))).scalar_one()
        for i in range(5):
            t = Tenant(slug=f"{prefix}-{i}", name=f"Sucursal {i}", plan="completo", status="trial")
            s.add(t)
            await s.flush()
            s.add(Membership(tenant_id=t.id, user_id=owner.id, role="owner"))

    async def clean(s) -> None:
        ids = select(Tenant.id).where(Tenant.slug.like(f"{prefix}-%"))
        for model in (AuditEvent, Membership):
            await s.execute(delete(model).where(model.tenant_id.in_(ids)))
        await s.execute(delete(Tenant).where(Tenant.slug.like(f"{prefix}-%")))

    db(branches)
    try:
        r = admin.patch(f"/api/admin/tenants/{SLUG}", json={"plan": "completo"})
        assert r.status_code == 409 and "5 tiendas" in r.json()["detail"]
    finally:
        db(clean)


def test_la_cocina_consulta_el_plan():
    r = login("cocina@laesquina.test").get("/api/panel/laesquina/plan").json()
    assert r["name"] == "Crece" and r["features"] == ["cash", "gps", "online_payment", "zones"]
