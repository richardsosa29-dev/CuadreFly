"""Pagos a motorizados por R4 con el banco simulado: una sola vez, a la tasa vista y con reverso limpio."""

import asyncio
import hmac
import json
import threading
import time
import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import httpx
import pytest
from sqlalchemy import delete, func, select, update

from app.config import Settings
from app.crypto import encrypt
from app.models import (
    AuditEvent, Payment, R4Credentials, R4Event, RiderLedgerEntry, RiderPayout, RiderPayoutBatch, RiderPayoutEntry, RiderProfile,
    Tenant,
)  # fmt: skip
from app.money import usd_to_bs_cents
from app.r4 import adapter

from .conftest import PASSWORD, client, login
from .test_delivery_geolocalizacion import gps  # noqa: F401
from .test_liquidacion_r4_motorizados import CUADRE, ajuste, caja, cuenta, entregar, tienda  # noqa: F401
from .test_rider_mode import moto  # noqa: F401
from .test_planes import PANEL, SLUG, _tenant_id, boss, db, growing, plan  # noqa: F401

PAGOS = f"{PANEL}/payouts"
BANCO = "/api/dev/r4/payouts"
DATOS = {"cedula_rif": "V-12345678", "phone_pagomovil": "0414-555-1234", "bank_code": "0102"}


# --- Códigos del banco ------------------------------------------------------------------


@pytest.mark.parametrize(
    ("code", "outcome"),
    [("ACCP", "paid"), ("BE01", "failed"), ("AM04", "failed"), ("AC01", "failed"), ("15", "failed"),
     ("AC00", "processing"), ("AB01", "processing"), ("AM05", "processing"), ("DU01", "processing"), ("91", "processing"), ("AB07", "processing"), ("RARO", "processing"), (None, "processing")],
)  # fmt: skip
def test_solo_un_rechazo_claro_devuelve_el_saldo(code, outcome):
    assert adapter.parse_payout({"code": code}).outcome == outcome


def test_no_se_guardan_datos_personales_de_la_respuesta():
    r = adapter.parse_payout({"code": "ACCP", "reference": "123", "Cedula": "V1", "Telefono": "58", "Cuenta": "01"})
    assert r.raw == {"code": "ACCP", "reference": "123"}


@pytest.mark.parametrize(
    ("to", "path", "body", "signed"),
    [
        (adapter.PayoutTo("V12345678", phone="584145555555", bank_code="0163"), "/CreditoInmediato",
         {"Banco": "0163", "Cedula": "V12345678", "Telefono": "04145555555", "Monto": "1.00", "Concepto": "Pago Honorarios"},
         "0163V12345678041455555551.00"),
        (adapter.PayoutTo("V12345678", account="01690547895468745212"), "/CICuentas",
         {"Cedula": "V12345678", "Cuenta": "01690547895468745212", "Monto": "1.00", "Concepto": "Pago Honorarios"},
         "V12345678016905478954687452121.00"),
    ],
)  # fmt: skip
def test_la_peticion_es_la_de_la_guia(monkeypatch, to, path, body, signed):
    """Ejemplos de la guía R4 Conecta v3.1, sección 2.5.1."""
    seen: list[httpx.Request] = []

    def bank(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"code": "AC00", "message": "En espera", "uuid": "e63a7892"})

    real = httpx.AsyncClient
    monkeypatch.setattr(adapter.httpx, "AsyncClient", lambda **k: real(**k, transport=httpx.MockTransport(bank)))

    async def go() -> None:
        r4 = adapter.R4Adapter("llave")
        r = await r4.send_payout(key="k", amount_bs_cents=100, to=to, concept="Pago Honorarios")
        assert (r.outcome, r.operation_id) == ("processing", "e63a7892")
        await r4.get_payout_status(key="k", operation_id="e63a7892")
        assert (await r4.get_payout_status(key="k", operation_id=None)).outcome == "processing"

    asyncio.run(go())
    send, ask = seen  # sin uuid no se pregunta
    assert str(send.url) == f"https://r4conecta.mibanco.com.ve{path}" and json.loads(send.content) == body
    assert send.headers["Authorization"] == hmac.new(b"llave", signed.encode(), "sha256").hexdigest()
    assert send.headers["Commerce"] == "llave"
    assert ask.url.path == "/ConsultarOperaciones" and json.loads(ask.content) == {"uuid": "e63a7892"}
    assert ask.headers["Authorization"] == hmac.new(b"llave", b"e63a7892", "sha256").hexdigest()


def test_avisos_de_cobro_como_los_manda_r4():
    base = {
        "IdComercio": "13536734", "TelefonoComercio": "04125555555", "TelefonoEmisor": "04145555555",
        "Concepto": "PAGO SERVICIO 452", "BancoEmisor": "134", "Monto": "123.13",
        "FechaHora": "2026-09-02T16:50:48.421Z", "Referencia": "83736278", "CodigoRed": "00",
    }  # fmt: skip
    n = adapter.parse_notifica(base)
    assert (n.payer_phone, n.payer_bank, n.cedula, n.amount_bs_cents) == ("584145555555", "0134", None, 12313)
    # Transferencia a número de teléfono: trae la cédula donde iba el teléfono.
    n = adapter.parse_notifica({**base, "TelefonoEmisor": "V13536733"})
    assert (n.payer_phone, n.cedula) == (None, "V13536733")
    with pytest.raises(adapter.PayloadError):
        adapter.parse_notifica({**base, "CodigoRed": "51"})


def test_solo_se_encienden_en_produccion():
    ok = {
        "app_env": "production", "r4_mode": "production", "jwt_secret": "x" * 40, "credentials_key": "k" * 44,
        "seed_password": "otra", "login_code": "off", "smtp_host": None,
    }  # fmt: skip
    assert not Settings(_env_file=None, **ok).r4_payouts_on
    assert Settings(_env_file=None, **ok, r4_payouts_enabled=True).r4_payouts_on
    with pytest.raises(ValueError, match="R4_PAYOUTS_ENABLED"):
        Settings(_env_file=None, **{**ok, "r4_mode": "sandbox"}, r4_payouts_enabled=True)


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
    for _ in range(100):
        b = boss.get(f"{PAGOS}/{batch_id}").json()
        # «processing» empieza antes de llamar al banco: se espera también su primera respuesta.
        if b["status"] in states and (b["status"] != "processing" or all(p["bank_response_code"] for p in b["payouts"])):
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
    assert p["destination"] == {"cedula": "V12345678", "phone": "0414-555-1234", "bank_code": "0102", "account": None}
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
    # Días después el dinero regresa a la cuenta de la tienda: lo marca el dueño.
    back = {"password": PASSWORD, "outcome": "returned"}
    assert boss.post(f"{PAGOS}/items/{pid}/resolve", json=back).json()["status"] == "reversed"
    assert neto(boss, rid) == 800
    assert boss.post(f"{PAGOS}/items/{pid}/resolve", json=back).status_code == 409


def test_un_rechazo_tardio_no_dice_de_cual_es(ficha, banco, boss):  # noqa: F811
    """El aviso de rechazo de la guía llega sin identificador: hay que preguntar por los que esperan."""
    a, b = ficha(300), ficha(400)
    banco("wait")
    lote = pagar(boss, a, b)
    for _ in range(100):  # hasta que los dos hayan salido y tengan respuesta
        lote = boss.get(f"{PAGOS}/{lote['id']}").json()
        if all(p["bank_response_code"] == "AC00" for p in lote["payouts"]):
            break
        time.sleep(0.1)
    bad = next(p["id"] for p in lote["payouts"] if p["rider_id"] == a)
    contesta(bad, "rejected")
    for _ in range(50):
        states = {p["rider_id"]: p["status"] for p in boss.get(f"{PAGOS}/{lote['id']}").json()["payouts"]}
        if states[a] == "failed":
            break
        time.sleep(0.1)
    assert states == {a: "failed", b: "processing"}
    assert (neto(boss, a), neto(boss, b)) == (300, 0)
    contesta(next(p["id"] for p in lote["payouts"] if p["rider_id"] == b), "paid")
    esperar(boss, lote["id"], "partial")


def test_conexion_cortada_no_se_reenvia(ficha, banco, boss):  # noqa: F811
    rid = ficha(500)
    banco("timeout")
    b = esperar(boss, pagar(boss, rid)["id"], "processing")
    for _ in range(50):
        p = boss.get(f"{PAGOS}/{b['id']}").json()["payouts"][0]
        if p["bank_response_code"]:
            break
        time.sleep(0.1)
    assert p["bank_response_code"] == "SIN_RESPUESTA" and p["concept"].startswith("MOTO ")

    async def sent(s) -> int:
        from app import events

        tid = await _tenant_id(s)
        n = int(await events.redis().get(f"banco:envios:{tid}"))
        await events.redis().aclose()
        events._redis = None
        counts.append(n)

    counts: list[int] = []
    db(sent)
    banco("approve")
    assert boss.post(f"{PAGOS}/{b['id']}/refresh").json()["status"] == "processing"
    db(sent)
    assert counts[0] == counts[1]  # consultar no volvió a mandar dinero


def test_pago_a_una_cuenta(ficha, boss):  # noqa: F811
    rid = ficha(500)
    url = f"{CUADRE}/riders/{rid}"
    cuenta20 = {"method": "account", "cedula_rif": "V12345678", "account": "0102-0488-76-0100026670"}
    assert boss.patch(url, json={"payout": {**cuenta20, "account": "0102048876"}}).status_code == 422
    r = boss.patch(url, json={"payout": cuenta20})
    assert r.status_code == 200 and r.json()["bank_code"] == "0102" and r.json()["phone"] is None
    assert "0100026670" not in r.text and r.json()["account"].endswith("6670")
    draft = preparar(boss, rid).json()["batch"]
    assert draft["payouts"][0]["destination"]["account"] == "01020488760100026670"
    assert autorizar(boss, draft).status_code == 200
    esperar(boss, draft["id"], "paid")


def test_aviso_perdido_se_recupera_consultando(ficha, banco, boss):  # noqa: F811
    from app import events
    from app.r4 import simulator

    rid = ficha(600)
    banco("wait")
    b = esperar(boss, pagar(boss, rid)["id"], "processing")

    async def bank_pays(s) -> None:
        key = (await s.execute(select(RiderPayout.r4_operation_id).where(RiderPayout.rider_id == uuid.UUID(rid)))).scalar_one()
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


def test_avisos_falsos_y_respuestas_que_espera_r4(ficha, banco, boss):  # noqa: F811
    from app.crypto import decrypt

    rid = ficha(500)
    banco("wait")
    b = esperar(boss, pagar(boss, rid)["id"], "processing")
    got: dict = {}

    async def read(s) -> None:
        got["id"] = (await s.execute(select(RiderPayout.r4_operation_id).where(RiderPayout.rider_id == uuid.UUID(rid)))).scalar_one()
        for slug in (SLUG, "laesquina"):
            cred = (await s.execute(select(R4Credentials).join(Tenant, Tenant.id == R4Credentials.tenant_id).where(Tenant.slug == slug))).scalar_one()
            got[slug] = decrypt(cred.uuid_token_enc)

    db(read)
    notice = {"id": got["id"], "code": "ACCP", "reference": "11112222", "success": True, "Cedula": "V12345678"}
    web = client()
    for path in ("/r4/SIMF", "/SIMF"):  # en la raíz también, como en la guía
        assert web.post(path, json=notice, headers={"Authorization": "falso"}).status_code == 401
    # El token de otra tienda no cierra el pago de esta.
    assert web.post("/SIMF", json=notice, headers={"Authorization": got["laesquina"]}).status_code == 200
    time.sleep(0.5)
    assert boss.get(f"{PAGOS}/{b['id']}").json()["status"] == "processing"
    r = web.post("/SIMF", json=notice, headers={"Authorization": got[SLUG]})
    assert r.json() == {"status": True}
    assert esperar(boss, b["id"], "paid")["payouts"][0]["r4_reference"] == "11112222"

    # Un cobro se contesta con «abono»: sin esa palabra R4 le devuelve el dinero al cliente.
    pago = {"TelefonoEmisor": "04145555555", "BancoEmisor": "134", "Monto": "1.00", "Referencia": str(uuid.uuid4().int)[:9], "CodigoRed": "00"}
    for _ in range(2):  # y el reintento, igual
        assert web.post("/R4notifica", json=pago, headers={"Authorization": got[SLUG]}).json() == {"abono": True}
    consulta = {"IdCliente": "13536734", "Monto": "135.36", "TelefonoComercio": "04129196699"}
    assert web.post("/R4consulta", json=consulta, headers={"Authorization": got[SLUG]}).json() == {"status": True}

    async def stored(s) -> None:
        rows = (await s.execute(select(R4Event.payload).where(R4Event.kind == "simf"))).scalars().all()
        assert rows and "V12345678" not in str(rows)
        await s.execute(delete(Payment).where(Payment.reference == pago["Referencia"]))

    db(stored)


def test_mis_ganancias(entregar, moto, boss):  # noqa: F811
    o = entregar({"user_id": moto.user_id})
    mine = moto.api.get("/api/rider/earnings").json()
    assert len(mine) == 1 and [r["number"] for r in mine[0]["rides"]] == [o["number"]]
    s = mine[0]
    assert s["earned_usd_cents"] == o["rider_net_earning_usd_cents"] and s["cash_usd_cents"] == o["total_usd_cents"]
    assert s["net_usd_cents"] == s["earned_usd_cents"] - s["cash_usd_cents"] and s["payouts"] == []
    assert client().get("/api/rider/earnings").status_code == 401
