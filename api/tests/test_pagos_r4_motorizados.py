"""Pagos a motorizados por R4 con el banco simulado: una sola vez, a la tasa vista y con reverso limpio."""

import threading
import time
import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import delete, func, select, update

from app.config import Settings
from app.crypto import encrypt
from app.models import (
    AuditEvent, R4Credentials, R4Event, RiderLedgerEntry, RiderPayout, RiderPayoutBatch, RiderPayoutEntry, RiderProfile,
)  # fmt: skip
from app.money import usd_to_bs_cents
from app.r4 import adapter

from .conftest import CSRF, PASSWORD, client, login
from .test_delivery_geolocalizacion import gps  # noqa: F401
from .test_liquidacion_r4_motorizados import CUADRE, ajuste, caja, cuenta, entregar, tienda  # noqa: F401
from .test_planes import PANEL, SLUG, _tenant_id, boss, db, growing, plan  # noqa: F401

PAGOS = f"{PANEL}/payouts"
BANCO = "/api/dev/r4/payouts"
DATOS = {"cedula_rif": "V-12345678", "phone_pagomovil": "0414-555-1234", "bank_code": "0102"}


# --- Códigos del banco ------------------------------------------------------------------


@pytest.mark.parametrize(
    ("code", "outcome"),
    [("ACCP", "paid"), ("BE01", "failed"), ("AM04", "failed"), ("AC00", "processing"),
     ("91", "processing"), ("AB07", "processing"), ("RARO", "processing"), (None, "processing")],
)  # fmt: skip
def test_solo_un_rechazo_claro_devuelve_el_saldo(code, outcome):
    assert adapter.parse_payout({"Codigo": code}).outcome == outcome


def test_no_se_guardan_datos_personales_de_la_respuesta():
    r = adapter.parse_payout({"Codigo": "ACCP", "Referencia": "123", "Cedula": "V1", "Telefono": "58", "CuentaOrigen": "01"})
    assert r.raw == {"Codigo": "ACCP", "Referencia": "123"}


def test_en_produccion_no_se_encienden_a_medias():
    ok = {
        "app_env": "production", "r4_mode": "production", "jwt_secret": "x" * 40, "credentials_key": "k" * 44,
        "seed_password": "otra", "login_code": "off", "smtp_host": None,
    }  # fmt: skip
    assert not Settings(_env_file=None, **ok).r4_payouts_on
    with pytest.raises(ValueError, match="R4_PAYOUTS_ENABLED"):
        Settings(_env_file=None, **ok, r4_payouts_enabled=True)


# --- Con la app --------------------------------------------------------------------------


@pytest.fixture
def banco(gps, boss):  # noqa: F811
    """La tienda con R4 conectado; devuelve cómo decirle al banco qué contestar."""

    async def connect(s) -> None:
        token = str(uuid.uuid4())
        from app.crypto import token_hash

        await s.execute(
            update(R4Credentials)
            .where(R4Credentials.tenant_id == await _tenant_id(s))
            .values(uuid_token_enc=encrypt(token), uuid_token_hash=token_hash(token), commerce_token_enc=encrypt("t"))
        )

    db(connect)

    def mode(value: str) -> None:
        assert client().post(f"{BANCO}/mode", json={"slug": SLUG, "mode": value}).status_code == 204

    mode("approve")
    yield mode
    mode("approve")

    async def clean(s) -> None:
        await s.execute(delete(RiderPayoutBatch).where(RiderPayoutBatch.tenant_id == await _tenant_id(s)))

    db(clean)


@pytest.fixture
def ficha(banco, boss):  # noqa: F811
    """Crea motorizados con Pago Móvil activo y, si se pide, saldo a favor."""
    made: list[str] = []

    def make(cents: int = 0, payout: bool = True) -> str:
        rid = boss.post(f"{CUADRE}/riders", json={"name": f"Pago {uuid.uuid4().hex[:6]}"}).json()["id"]
        made.append(rid)
        if payout:
            assert boss.patch(f"{CUADRE}/riders/{rid}", json={"payout": DATOS, "payout_enabled": True}).status_code == 200
        if cents:
            assert ajuste(boss, rid, "goal_bonus", cents).status_code == 201
        return rid

    yield make
    db(lambda s: s.execute(delete(RiderProfile).where(RiderProfile.id.in_([uuid.UUID(x) for x in made]))))


def preparar(boss, *riders: str, **extra):  # noqa: F811
    return boss.post(PAGOS, json={"request_id": str(uuid.uuid4()), "rider_ids": list(riders) or None, **extra})


def autorizar(boss, batch: dict, **extra):  # noqa: F811
    return boss.post(f"{PAGOS}/{batch['id']}/approve", json={"password": PASSWORD, "rate": batch["rate"], **extra})


def esperar(boss, batch_id: str, *states: str) -> dict:  # noqa: F811
    for _ in range(50):
        b = boss.get(f"{PAGOS}/{batch_id}").json()
        if b["status"] in states:
            return b
        time.sleep(0.1)
    raise AssertionError(f"el lote quedó en {b['status']}, se esperaba {states}")


def pagar(boss, *riders: str) -> dict:  # noqa: F811
    r = preparar(boss, *riders)
    assert r.status_code == 201, r.text
    r = autorizar(boss, r.json()["batch"])
    assert r.status_code == 200, r.text
    return r.json()


def contesta(pid: str, outcome: str) -> None:
    r = client().post(f"{BANCO}/{pid}/answer", json={"slug": SLUG, "outcome": outcome})
    assert r.status_code == 204, r.text


def neto(boss, rid: str) -> int:  # noqa: F811
    return cuenta(boss, rid)["net_usd_cents"]


def test_pago_completo_a_la_tasa_congelada(ficha, boss):  # noqa: F811
    rid = ficha(1234)
    draft = preparar(boss, rid).json()["batch"]
    p = draft["payouts"][0]
    # El dueño ve los datos exactos antes de autorizar; nada se ha movido.
    assert p["destination"] == {"cedula": "V12345678", "phone": "0414-555-1234", "bank_code": "0102"}
    assert p["data_changed_recently"] and neto(boss, rid) == 1234
    assert p["amount_ves_cents"] == usd_to_bs_cents(1234, Decimal(draft["rate"]))

    assert autorizar(boss, draft).status_code == 200
    done = esperar(boss, draft["id"], "paid")
    p = done["payouts"][0]
    assert p["r4_reference"].isdigit() and p["amount_ves_cents"] == draft["total_ves_cents"] and done["rate"] == draft["rate"]
    assert "12345678" not in p["destination"]["cedula"]
    assert neto(boss, rid) == 0
    assert preparar(boss, rid).status_code == 409  # no queda nada que pagar


def test_autorizar_a_la_vez_paga_una_sola_vez(ficha, boss):  # noqa: F811
    rid = ficha(1000)
    a, b = (preparar(boss, rid).json()["batch"] for _ in range(2))  # dos borradores por el mismo dinero
    codes: list[int] = []
    jobs = [threading.Thread(target=lambda x=x: codes.append(autorizar(boss, x).status_code)) for x in (a, a, b, b)]
    for j in jobs:
        j.start()
    for j in jobs:
        j.join()
    assert sorted(codes) == [200, 409, 409, 409], codes

    async def check(s) -> None:
        mine = RiderPayout.rider_id == uuid.UUID(rid)
        live = (await s.execute(select(func.count()).select_from(RiderPayout).where(mine, RiderPayout.idempotency_key.is_not(None)))).scalar_one()
        paid = (
            await s.execute(select(func.sum(RiderLedgerEntry.amount_usd_cents)).where(
                RiderLedgerEntry.rider_id == uuid.UUID(rid), RiderLedgerEntry.kind == "payout"))
        ).scalar_one()  # fmt: skip
        assert (live, paid) == (1, -1000)

    db(check)
    assert neto(boss, rid) == 0


def test_un_asiento_no_cabe_en_dos_pagos_vivos(ficha, boss):  # noqa: F811
    rid = ficha(700)
    esperar(boss, pagar(boss, rid)["id"], "paid")

    async def twice(s) -> None:
        row = (
            await s.execute(select(RiderPayoutEntry).join(RiderPayout).where(RiderPayout.rider_id == uuid.UUID(rid)).limit(1))
        ).scalar_one()
        s.add(RiderPayoutEntry(tenant_id=row.tenant_id, payout_id=row.payout_id, entry_id=row.entry_id))

    with pytest.raises(Exception, match="uq_rider_payout_entries_live"):
        db(twice)


def test_el_banco_rechaza_y_el_saldo_vuelve(ficha, banco, boss):  # noqa: F811
    rid = ficha(900)
    banco("reject")
    failed = esperar(boss, pagar(boss, rid)["id"], "failed")
    p = failed["payouts"][0]
    assert p["bank_response_code"] == "BE01" and "cédula" in p["bank_message"]
    assert neto(boss, rid) == 900
    kinds = sorted(e["kind"] for e in boss.get(f"{CUADRE}/riders/{rid}/entries").json())
    assert kinds == ["adjustment", "payout", "payout_reversal"]
    # Se corrige y se paga de nuevo, con otra clave.
    banco("approve")
    esperar(boss, pagar(boss, rid)["id"], "paid")
    assert neto(boss, rid) == 0


def test_sin_respuesta_queda_en_espera_hasta_el_aviso(ficha, banco, boss):  # noqa: F811
    rid = ficha(800)
    banco("wait")
    b = esperar(boss, pagar(boss, rid)["id"], "processing")
    pid = b["payouts"][0]["id"]
    for _ in range(3):  # consultar no reenvía ni cierra nada
        assert boss.post(f"{PAGOS}/{b['id']}/refresh").json()["status"] == "processing"
    assert neto(boss, rid) == 0 and preparar(boss, rid).status_code == 409
    contesta(pid, "paid")
    assert esperar(boss, b["id"], "paid")["payouts"][0]["r4_reference"]
    contesta(pid, "paid")  # el mismo aviso otra vez
    assert neto(boss, rid) == 0
    # Días después el banco lo devuelve.
    contesta(pid, "returned")
    esperar(boss, b["id"], "reversed")
    assert neto(boss, rid) == 800
    # Y si luego se contradice, el saldo no se mueve solo.
    contesta(pid, "paid")
    for _ in range(20):
        p = boss.get(f"{PAGOS}/{b['id']}").json()["payouts"][0]
        if p["review_note"]:
            break
        time.sleep(0.1)
    # El aviso «pagado» ya se había recibido: es un reintento y se descarta sin tocar nada.
    assert p["status"] == "reversed" and neto(boss, rid) == 800


def test_aviso_perdido_se_recupera_consultando(ficha, banco, boss):  # noqa: F811
    from app import events
    from app.r4 import simulator

    rid = ficha(600)
    banco("wait")
    b = esperar(boss, pagar(boss, rid)["id"], "processing")

    async def bank_pays(s) -> None:
        key = (await s.execute(select(RiderPayout.idempotency_key).where(RiderPayout.rider_id == uuid.UUID(rid)))).scalar_one()
        assert await simulator.answer(key, "ACCP")
        await events.redis().aclose()
        events._redis = None

    db(bank_pays)  # el banco pagó, pero su aviso no llegó
    assert boss.post(f"{PAGOS}/{b['id']}/refresh").json()["status"] == "paid"


def test_efectivo_en_mano_y_pago_digital(ficha, entregar, banco, boss):  # noqa: F811
    rid = ficha()
    cash = entregar({"rider_id": rid})
    # Debe efectivo: no hay pago digital.
    assert neto(boss, rid) < 0 and preparar(boss, rid).status_code == 409
    # Con lo que gane después, se le paga solo la diferencia y se queda con el efectivo.
    assert ajuste(boss, rid, "goal_bonus", cash["total_usd_cents"]).status_code == 201
    owed = neto(boss, rid)
    assert owed == cash["rider_net_earning_usd_cents"]
    banco("reject")
    esperar(boss, pagar(boss, rid)["id"], "failed")
    c = cuenta(boss, rid)  # al rechazarse, todo vuelve a como estaba, también el efectivo
    assert c["net_usd_cents"] == owed and c["cash"]["usd_cents"] == cash["total_usd_cents"]
    banco("approve")
    b = esperar(boss, pagar(boss, rid)["id"], "paid")
    assert b["total_usd_cents"] == owed
    c = cuenta(boss, rid)
    assert c["net_usd_cents"] == 0 and c["cash"]["value_usd_cents"] == 0
    assert caja(boss, rid, "usd", 1).status_code == 409


def test_lote_con_todos_los_saldos(ficha, boss):  # noqa: F811
    a, b, sin_datos, sin_saldo = ficha(500), ficha(300), ficha(400, payout=False), ficha()
    r = preparar(boss).json()
    ids = {p["rider_id"] for p in r["batch"]["payouts"]}
    assert {a, b} <= ids and not {sin_datos, sin_saldo} & ids
    assert sin_datos in {x["rider_id"] for x in r["skipped"]} and sin_saldo not in {x["rider_id"] for x in r["skipped"]}
    assert autorizar(boss, r["batch"]).status_code == 200
    done = esperar(boss, r["batch"]["id"], "paid")
    assert len({p["r4_reference"] for p in done["payouts"]}) == len(done["payouts"])


def test_si_algo_cambia_hay_que_mirar_otra_vez(ficha, boss):  # noqa: F811
    rid = ficha(500)
    draft = preparar(boss, rid).json()["batch"]
    assert autorizar(boss, draft, rate="1.0000").status_code == 409  # no es la tasa vigente
    assert ajuste(boss, rid, "goal_bonus", 100).status_code == 201
    assert autorizar(boss, draft).status_code == 409
    assert boss.get(f"{PAGOS}/{draft['id']}").json()["total_usd_cents"] == 600  # el borrador se puso al día
    # Alguien cambia el teléfono justo antes de autorizar.
    other = {**DATOS, "phone_pagomovil": "0412-000-9999"}
    assert boss.patch(f"{CUADRE}/riders/{rid}", json={"payout": other}).status_code == 200
    assert autorizar(boss, draft).status_code == 409
    assert neto(boss, rid) == 600
    assert autorizar(boss, draft).status_code == 200
    esperar(boss, draft["id"], "paid")


def test_topes(ficha, boss):  # noqa: F811
    rid = ficha(200_01)
    r = autorizar(boss, preparar(boss, rid).json()["batch"])
    assert r.status_code == 409 and "máximo" in r.json()["detail"]
    many = [ficha(180_00) for _ in range(3)]
    r = autorizar(boss, preparar(boss, *many).json()["batch"])
    assert r.status_code == 409 and "por día" in r.json()["detail"]
    assert all(neto(boss, x) == 180_00 for x in many)


def test_solo_el_dueno_y_con_su_clave(ficha, boss, admin):  # noqa: F811
    rid = ficha(500)
    draft = preparar(boss, rid).json()["batch"]
    assert autorizar(boss, draft, password="otra-clave").status_code == 403
    assert autorizar(admin, draft).status_code == 403  # CuadreFly no mueve el dinero de la tienda
    seen = admin.get(f"{PAGOS}/{draft['id']}").json()["payouts"][0]["destination"]
    assert "12345678" not in seen["cedula"]
    caja_ = login("caja@laesquina.test")
    assert caja_.get("/api/panel/laesquina/payouts").status_code == 403
    dueno = login("dueno@laesquina.test")  # otra tienda
    assert dueno.get(f"/api/panel/laesquina/payouts/{draft['id']}").status_code == 404
    assert boss.delete(f"{PAGOS}/{draft['id']}").status_code == 204
    assert neto(boss, rid) == 500


def test_cierre_a_mano_solo_si_lleva_rato(ficha, banco, boss):  # noqa: F811
    rid = ficha(500)
    banco("wait")
    b = esperar(boss, pagar(boss, rid)["id"], "processing")
    pid = b["payouts"][0]["id"]
    url, body = f"{PAGOS}/items/{pid}/resolve", {"password": PASSWORD, "outcome": "failed"}
    assert boss.post(url, json=body).status_code == 409
    old = datetime.now(UTC) - timedelta(minutes=16)
    db(lambda s: s.execute(update(RiderPayout).where(RiderPayout.id == uuid.UUID(pid)).values(sent_at=old)))
    assert boss.post(url, json={**body, "outcome": "paid"}).status_code == 422  # falta la referencia
    assert boss.post(url, json=body).json()["status"] == "failed"
    assert neto(boss, rid) == 500
    # Resulta que sí había salido: queda marcado para revisar y no se mueve nada solo.
    contesta(pid, "paid")
    for _ in range(30):
        p = boss.get(f"{PAGOS}/{b['id']}").json()["payouts"][0]
        if p["review_note"]:
            break
        time.sleep(0.1)
    assert "SÍ salió" in p["review_note"] and p["status"] == "failed" and neto(boss, rid) == 500

    async def check(s) -> None:
        found = await s.execute(select(AuditEvent).where(AuditEvent.action == "rider.payout_contradiction"))
        assert any(x.data["payout_id"] == pid for x in found.scalars())

    db(check)


def test_aviso_falso_o_con_otro_monto_no_cierra_nada(ficha, banco, boss):  # noqa: F811
    from app.crypto import decrypt

    rid = ficha(500)
    banco("wait")
    b = esperar(boss, pagar(boss, rid)["id"], "processing")
    got: dict = {}

    async def read(s) -> None:
        got["key"] = (await s.execute(select(RiderPayout.idempotency_key).where(RiderPayout.rider_id == uuid.UUID(rid)))).scalar_one()
        cred = (await s.execute(select(R4Credentials).where(R4Credentials.tenant_id == await _tenant_id(s)))).scalar_one()
        got["token"] = decrypt(cred.uuid_token_enc)

    db(read)
    notice = {"Id": got["key"], "Codigo": "ACCP", "Referencia": "11112222", "Monto": "1.00", "Cedula": "V12345678"}
    web = client()
    assert web.post("/r4/SIMF", json=notice, headers={**CSRF, "Authorization": "falso"}).status_code == 401
    assert web.post("/r4/SIMF", json=notice, headers={**CSRF, "Authorization": got["token"]}).status_code == 200
    for _ in range(30):
        p = boss.get(f"{PAGOS}/{b['id']}").json()["payouts"][0]
        if p["review_note"]:
            break
        time.sleep(0.1)
    assert p["status"] == "processing" and "monto distinto" in p["review_note"]

    async def stored(s) -> None:
        rows = (await s.execute(select(R4Event.payload).where(R4Event.kind == "simf"))).scalars().all()
        assert rows and "V12345678" not in str(rows)

    db(stored)
