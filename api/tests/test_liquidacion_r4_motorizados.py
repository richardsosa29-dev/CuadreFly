"""Liquidación de motorizados: tarifa real, comisión, efectivo en mano, entregas a caja y ajustes."""

import threading
import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import delete, select, text, update
from sqlalchemy.exc import DBAPIError

from app.delivery_pricing import Breakdown
from app.models import AuditEvent, Order, RiderLedgerEntry, RiderProfile
from app.settlement import Cash, cash_value, commission_cents

from .conftest import client, login
from .test_delivery_geolocalizacion import LEJOS, borrar, cotizar, draft, gps, ip  # noqa: F401
from .test_planes import DELIVERY, PANEL, STORE, boss, db, growing, plan  # noqa: F401
from .test_rider_mode import moto, paso, token_de  # noqa: F401

CUADRE = f"{PANEL}/settlements"


# --- Cuentas puras ----------------------------------------------------------------------


@pytest.mark.parametrize(
    ("gross", "kind", "value", "expected"),
    [
        (300, "percent", 1000, 30), (305, "percent", 1000, 31), (333, "percent", 1250, 42), (300, "percent", 10_000, 300),
        (300, "fixed", 50, 50), (40, "fixed", 50, 40), (300, "none", 999, 0), (0, "percent", 1000, 0),
    ],
)  # fmt: skip
def test_comision_exacta(gross, kind, value, expected):
    assert commission_cents(gross, kind, value) == expected


def test_la_tarifa_real_no_baja_por_el_subsidio():
    assert Breakdown(base_usd_cents=200, subsidy_usd_cents=100, fee_usd_cents=150, minimum_usd_cents=50).gross_usd_cents == 200
    assert Breakdown(base_usd_cents=100, fee_usd_cents=150, minimum_usd_cents=50).gross_usd_cents == 150


def test_el_efectivo_en_partes_termina_en_cero():
    held = Cash(cents=100_000, value_usd_cents=107)
    for part in (33_333, 33_333, 33_334):
        v = cash_value(held, part)
        held.cents -= part
        held.value_usd_cents -= v
    assert (held.cents, held.value_usd_cents) == (0, 0)


# --- Con la app --------------------------------------------------------------------------


@pytest.fixture
def tienda(gps, boss):  # noqa: F811
    """Ajusta la comisión o el delivery gratis de la tienda y lo deja como estaba."""
    before = boss.get(DELIVERY).json()

    def change(**fields) -> None:
        r = boss.put(DELIVERY, json={**boss.get(DELIVERY).json(), **fields})
        assert r.status_code == 200, r.text

    yield change
    assert boss.put(DELIVERY, json=before).status_code == 200


@pytest.fixture
def entregar(tienda, boss):  # noqa: F811
    """Crea un pedido, se lo da a un motorizado y lo entrega desde el panel."""
    made: list[str] = []

    def make(rider: dict | None, method: str = "efectivo_usd", paid: bool = False, deliver: bool = True) -> dict:
        q = cotizar(LEJOS)
        body = draft(
            LEJOS, address="Casa de prueba", customer={"name": "Cliente", "phone": f"0412-{uuid.uuid4().int % 10**7:07d}"},
            payment_method=method, send_via="whatsapp", delivery_token=q["delivery"]["token"],
        )  # fmt: skip
        r = client().post(f"{STORE}/orders", json=body, headers=ip())
        assert r.status_code == 201, r.text
        oid = r.json()["id"]
        made.append(oid)
        if paid:
            db(lambda s: s.execute(update(Order).where(Order.id == uuid.UUID(oid)).values(paid_at=datetime.now(UTC))))
        if rider is not None:
            r = boss.post(f"{PANEL}/orders/{oid}/rider", json=rider)
            assert r.status_code == 204, r.text
        steps = ("preparing", "ready", "on_the_way", "delivered") if deliver else ("preparing", "ready", "on_the_way")
        for status in steps:
            assert boss.patch(f"{PANEL}/orders/{oid}", json={"status": status}).status_code == 200
        return pedido(oid)

    yield make
    borrar([uuid.UUID(x) for x in made])


def pedido(oid: str) -> dict:
    out: dict = {}

    async def read(s) -> None:
        o = await s.get(Order, uuid.UUID(oid))
        out.update({c.name: getattr(o, c.name) for c in Order.__table__.columns})

    db(read)
    return out


@pytest.fixture
def externo(tienda, boss):  # noqa: F811
    """Un motorizado frecuente sin cuenta."""
    r = boss.post(f"{CUADRE}/riders", json={"name": f"Externo {uuid.uuid4().hex[:6]}"})
    assert r.status_code == 201, r.text
    rid = r.json()["id"]
    yield rid
    db(lambda s: s.execute(delete(RiderProfile).where(RiderProfile.id == uuid.UUID(rid))))


def cuenta(boss, rid: str) -> dict:  # noqa: F811
    r = boss.get(CUADRE)
    assert r.status_code == 200, r.text
    return next(x for x in r.json()["riders"] if x["rider_id"] == rid)


def caja(boss, rid: str, currency: str, cents: int, **extra):  # noqa: F811
    body = {"request_id": str(uuid.uuid4()), "currency": currency, "amount_cents": cents, **extra}
    return boss.post(f"{CUADRE}/riders/{rid}/cash", json=body)


def ajuste(boss, rid: str, category: str, cents: int, **extra):  # noqa: F811
    body = {"request_id": str(uuid.uuid4()), "category": category, "amount_usd_cents": cents, "reason": "Prueba", **extra}
    return boss.post(f"{CUADRE}/riders/{rid}/adjustments", json=body)


def test_delivery_gratis_no_castiga_al_motorizado(entregar, tienda, externo, boss):  # noqa: F811
    normal = entregar({"rider_id": externo}, method="zelle")
    tienda(free_delivery_from_usd_cents=1, rider_commission_kind="percent", rider_commission_value=1000)
    gratis = entregar({"rider_id": externo}, method="zelle")

    assert gratis["delivery_fee_usd_cents"] == 0
    gross = gratis["rider_gross_fee_usd_cents"]
    assert gross == normal["delivery_fee_usd_cents"] == normal["rider_gross_fee_usd_cents"] > 150
    assert gratis["rider_commission_usd_cents"] == commission_cents(gross, "percent", 1000)
    assert gratis["rider_net_earning_usd_cents"] == gross - gratis["rider_commission_usd_cents"]
    # Lo que ya se entregó no cambia al cambiar la comisión.
    assert normal["rider_commission_usd_cents"] == 0

    c = cuenta(boss, externo)
    assert (c["rides"], c["gross_usd_cents"], c["commission_usd_cents"]) == (2, 2 * gross, gratis["rider_commission_usd_cents"])
    assert c["net_usd_cents"] == c["earned_usd_cents"] == 2 * gross - c["commission_usd_cents"]
    assert c["cash"] == {"usd_cents": 0, "bs_cents": 0, "value_usd_cents": 0}


def test_el_subsidio_de_la_tienda_tampoco(entregar, gps, externo):  # noqa: F811
    gps(commercial_subsidy_usd_cents=60)
    o = entregar({"rider_id": externo}, method="zelle")
    assert o["rider_net_earning_usd_cents"] == o["rider_gross_fee_usd_cents"] == o["delivery_fee_usd_cents"] + 60


def test_efectivo_y_digital_se_cruzan(entregar, tienda, externo, boss):  # noqa: F811
    tienda(rider_commission_kind="fixed", rider_commission_value=50)
    digital = entregar({"rider_id": externo}, method="pago_movil", paid=True)
    cash = entregar({"rider_id": externo})
    earned = digital["rider_net_earning_usd_cents"] + cash["rider_net_earning_usd_cents"]
    c = cuenta(boss, externo)
    assert c["cash"]["usd_cents"] == cash["total_usd_cents"]
    assert c["net_usd_cents"] == earned - cash["total_usd_cents"] < 0  # debe entregar: no hay nada que pagarle

    assert caja(boss, externo, "usd", cash["total_usd_cents"] + 1).status_code == 409
    assert caja(boss, externo, "bs", 100).status_code == 409  # no tiene bolívares
    owes = -c["net_usd_cents"]
    # Quedarse con más de lo que ganó, no.
    assert caja(boss, externo, "usd", owes - 1, keep_rest=True).status_code == 409
    r = caja(boss, externo, "usd", owes, keep_rest=True)
    assert r.status_code == 200, r.text
    assert r.json()["net_usd_cents"] == 0 and r.json()["cash"]["value_usd_cents"] == 0


def test_los_bolivares_se_deben_en_bolivares(entregar, externo, boss):  # noqa: F811
    o = entregar({"rider_id": externo}, method="efectivo_bs")
    c = cuenta(boss, externo)
    assert c["cash"]["bs_cents"] == o["total_bs_cents"] and c["cash"]["usd_cents"] == 0
    half = o["total_bs_cents"] // 2
    assert caja(boss, externo, "bs", half).status_code == 200
    r = caja(boss, externo, "bs", o["total_bs_cents"] - half)
    assert r.json()["net_usd_cents"] == o["rider_net_earning_usd_cents"] and r.json()["cash"]["value_usd_cents"] == 0


def test_comision_propia_y_equipo(entregar, tienda, moto, boss):  # noqa: F811
    tienda(rider_commission_kind="percent", rider_commission_value=1000)
    rid = next(x["id"] for x in boss.get(f"{CUADRE}/riders").json() if x["has_account"] and x["name"] == "Moto Prueba" and x["is_active"]
               and x["id"] in fichas_de(moto.user_id))  # fmt: skip
    r = boss.patch(f"{CUADRE}/riders/{rid}", json={"commission": {"kind": "fixed", "value": 25}})
    assert r.status_code == 200 and r.json()["commission_value"] == 25
    assert entregar({"user_id": moto.user_id}, method="zelle")["rider_commission_usd_cents"] == 25
    assert boss.patch(f"{CUADRE}/riders/{rid}", json={"commission": None}).json()["commission_kind"] is None

    # Entregado por el propio motorizado desde su teléfono: se asienta igual.
    o = entregar({"user_id": moto.user_id}, method="zelle", deliver=False)
    assert paso(moto.api, str(o["id"]), "delivered").status_code == 200
    after = pedido(str(o["id"]))
    assert after["delivered_at"] and after["rider_commission_usd_cents"] == commission_cents(
        after["rider_gross_fee_usd_cents"], "percent", 1000
    )
    assert cuenta(boss, rid)["rides"] == 2


def fichas_de(user_id: str) -> list[str]:
    out: list[str] = []

    async def read(s) -> None:
        rows = await s.execute(select(RiderProfile.id).where(RiderProfile.user_id == uuid.UUID(user_id)))
        out.extend(str(x) for x in rows.scalars())

    db(read)
    return out


def test_dos_cierres_a_la_vez_asientan_una_sola_vez(entregar, externo, boss):  # noqa: F811
    o = entregar({"rider_id": externo}, deliver=False)
    oid = str(o["id"])
    rider = client()
    rider.headers["X-Driver-Token"] = token_de(boss, oid)
    codes: list[int] = []
    jobs = [
        threading.Thread(target=lambda: codes.append(boss.patch(f"{PANEL}/orders/{oid}", json={"status": "delivered"}).status_code)),
        threading.Thread(target=lambda: codes.append(paso(rider, oid, "delivered").status_code)),
    ]
    for j in jobs:
        j.start()
    for j in jobs:
        j.join()
    assert codes.count(200) == 1, codes
    kinds = sorted(e["kind"] for e in boss.get(f"{CUADRE}/riders/{externo}/entries").json())
    assert kinds == ["cash_collected", "delivery_earning"]


def test_sin_identificar_queda_pendiente(entregar, externo, boss):  # noqa: F811
    o = entregar(None)
    oid = str(o["id"])
    assert o["rider_net_earning_usd_cents"] is None
    assert oid in [x["id"] for x in boss.get(CUADRE).json()["unassigned"]]
    r = boss.post(f"{CUADRE}/orders/{oid}/rider", json={"rider_id": externo})
    assert r.status_code == 200 and r.json()["cash"]["usd_cents"] == o["total_usd_cents"]
    assert boss.post(f"{CUADRE}/orders/{oid}/rider", json={"rider_id": externo}).status_code == 409
    assert oid not in [x["id"] for x in boss.get(CUADRE).json()["unassigned"]]


def test_ajustes_con_motivo_y_sin_repetir(externo, boss):  # noqa: F811
    same = str(uuid.uuid4())
    for _ in range(2):
        r = ajuste(boss, externo, "rain_bonus", 500, request_id=same)
        assert r.status_code == 201 and r.json()["net_usd_cents"] == 500
    assert ajuste(boss, externo, "fuel_advance", 200).status_code == 422  # un adelanto resta
    assert ajuste(boss, externo, "other", 0).status_code == 422
    assert ajuste(boss, externo, "other", 100, reason="  ").status_code == 422
    assert ajuste(boss, externo, "fuel_advance", -200).json()["net_usd_cents"] == 300
    assert ajuste(boss, externo, "manual_payout", -301).status_code == 409
    assert ajuste(boss, externo, "manual_payout", -300).json()["net_usd_cents"] == 0
    last = boss.get(f"{CUADRE}/riders/{externo}/entries").json()
    assert len(last) == 3 and all(e["reason"] == "Prueba" and e["by"] for e in last)


def test_dos_pagos_a_la_vez_no_pasan_del_saldo(externo, boss):  # noqa: F811
    assert ajuste(boss, externo, "goal_bonus", 1000).status_code == 201
    codes: list[int] = []
    jobs = [threading.Thread(target=lambda: codes.append(ajuste(boss, externo, "manual_payout", -1000).status_code)) for _ in range(4)]
    for j in jobs:
        j.start()
    for j in jobs:
        j.join()
    assert sorted(codes) == [201, 409, 409, 409]


def test_el_libro_no_se_edita(externo, boss):  # noqa: F811
    assert ajuste(boss, externo, "goal_bonus", 100).status_code == 201
    mine = RiderLedgerEntry.rider_id == uuid.UUID(externo)
    for change in (update(RiderLedgerEntry).where(mine).values(amount_usd_cents=9), delete(RiderLedgerEntry).where(mine)):
        with pytest.raises(DBAPIError, match="inmutable"):
            db(lambda s, c=change: s.execute(c))
    assert cuenta(boss, externo)["net_usd_cents"] == 100


def test_datos_bancarios_cifrados(externo, boss):  # noqa: F811
    url = f"{CUADRE}/riders/{externo}"
    assert boss.patch(url, json={"payout_enabled": True}).status_code == 422  # sin datos no se activa
    good = {"cedula_rif": "V-12.345.678", "phone_pagomovil": "0414-555-1234", "bank_code": "0102"}
    for bad in ({"cedula_rif": "12"}, {"phone_pagomovil": "0212-555-1234"}, {"bank_code": "102"}):
        assert boss.patch(url, json={"payout": {**good, **bad}}).status_code == 422, bad
    r = boss.patch(url, json={"payout": good, "payout_enabled": True})
    assert r.status_code == 200, r.text
    assert "12345678" not in r.text and "5551234" not in r.text.replace("-", "") and r.json()["cedula"].endswith("678")

    async def check(s) -> None:
        raw = (await s.execute(text("SELECT payout_data_enc FROM riders WHERE id = :i"), {"i": externo})).scalar_one()
        assert "12345678" not in raw and "0102" not in raw
        logs = (await s.execute(select(AuditEvent.data).where(AuditEvent.action == "rider.updated"))).scalars().all()
        assert logs and "12345678" not in str(logs)

    db(check)


def test_permisos_y_tiendas_separadas(externo, moto, plan, boss):  # noqa: F811
    esquina = "/api/panel/laesquina/settlements"
    caja_, cocina = login("caja@laesquina.test"), login("cocina@laesquina.test")
    assert caja_.get(esquina).status_code == 200
    assert cocina.get(esquina).status_code == 403
    mine = next(x["id"] for x in caja_.get(f"{esquina}/riders").json() if x["name"] == "Motorizado La Esquina")
    one = {"request_id": str(uuid.uuid4()), "category": "other", "amount_usd_cents": 100, "reason": "Prueba"}
    assert caja_.post(f"{esquina}/riders/{mine}/adjustments", json=one).status_code == 403
    assert caja_.patch(f"{esquina}/riders/{mine}", json={"is_active": True}).status_code == 403
    # El motorizado no ve el cuadre, y la ficha de otra tienda no existe.
    assert moto.api.get(CUADRE).status_code == 404
    assert caja_.get(f"{esquina}/riders/{externo}/entries").status_code == 404
    assert boss.post(f"{CUADRE}/riders/{mine}/adjustments", json=one).status_code == 404
    assert boss.get(CUADRE, params={"from": "2026-01-01", "to": "2026-12-31"}).status_code == 422
    plan("esencial")
    assert boss.get(CUADRE).status_code == 403
    plan("pro")
