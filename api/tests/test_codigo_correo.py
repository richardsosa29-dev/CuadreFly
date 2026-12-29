"""Código por correo: vence en minutos, sirve una vez, se bloquea y sin él no hay sesión."""

import os
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest
import redis

from app.config import Settings

from .conftest import PASSWORD, add_member, client, last_code, login

R = redis.Redis.from_url(os.environ["REDIS_URL"], decode_responses=True)
SAFE = {"app_env": "production", "r4_mode": "sandbox", "jwt_secret": "x" * 40, "credentials_key": "otra",
        "seed_password": "otra-clave", "_env_file": None}


def other(code: str) -> str:
    return f"{(int(code) + 1) % 1_000_000:06d}"


def activate(c: httpx.Client, email: str) -> None:
    ch = c.post("/api/auth/email-code/start").json()["challenge"]
    r = c.post("/api/auth/email-code/confirm", json={"challenge": ch, "code": last_code(email)})
    assert r.status_code == 200 and r.json()["email_code"] == "on", r.text


def step_one(email: str, password: str) -> tuple[httpx.Client, httpx.Response]:
    c = client()
    return c, c.post("/api/auth/login", json={"email": email, "password": password})


@pytest.fixture
def persona(owner):
    """Alguien del equipo con el código activado: (correo, contraseña, sesión abierta)."""
    email, temp, _ = add_member(owner)
    c = login(email, temp)
    activate(c, email)
    return email, temp, c


def test_superadmin_no_entra_solo_con_la_contrasena():
    c, r = step_one("admin@cuadrefly.test", PASSWORD)
    assert r.status_code == 200 and r.json()["me"] is None
    assert "set-cookie" not in r.headers
    assert c.get("/api/auth/me").status_code == 401
    assert c.get("/api/admin/tenants").status_code == 401
    r = c.post("/api/auth/login/code",
               json={"challenge": r.json()["code"]["challenge"], "code": last_code("admin@cuadrefly.test")})
    assert r.status_code == 200 and c.get("/api/admin/tenants").status_code == 200


def test_el_codigo_sirve_una_vez_y_vence_en_minutos(persona):
    email, password, _ = persona
    c, r = step_one(email, password)
    ch, code = r.json()["code"]["challenge"], last_code(email)
    assert 0 < R.ttl(f"code:{ch}") <= 10 * 60
    assert code not in R.get(f"code:{ch}")  # solo se guarda su hash
    body = {"challenge": ch, "code": code}
    assert c.post("/api/auth/login/code", json=body).status_code == 200
    assert client().post("/api/auth/login/code", json=body).status_code == 410

    c, r = step_one(email, password)
    ch, code = r.json()["code"]["challenge"], last_code(email)
    R.expire(f"code:{ch}", 0)
    assert c.post("/api/auth/login/code", json={"challenge": ch, "code": code}).status_code == 410


def test_dos_usos_a_la_vez_solo_uno_entra(persona):
    email, password, _ = persona
    _, r = step_one(email, password)
    body = {"challenge": r.json()["code"]["challenge"], "code": last_code(email)}
    with ThreadPoolExecutor(5) as pool:
        got = list(pool.map(lambda _: client().post("/api/auth/login/code", json=body).status_code, range(5)))
    assert got.count(200) == 1, got


def test_se_bloquea_tras_5_codigos_malos_aunque_pida_otro(persona):
    email, password, _ = persona
    c, r = step_one(email, password)
    ch, code = r.json()["code"]["challenge"], last_code(email)
    got = [c.post("/api/auth/login/code", json={"challenge": ch, "code": other(code)}).status_code for _ in range(5)]
    assert got == [400, 400, 400, 400, 429]
    assert c.post("/api/auth/login/code", json={"challenge": ch, "code": code}).status_code != 200
    assert step_one(email, password)[1].status_code == 429


def test_intentos_en_paralelo_no_saltan_el_limite(persona):
    email, password, _ = persona
    _, r = step_one(email, password)
    ch, code = r.json()["code"]["challenge"], last_code(email)
    bad = {"challenge": ch, "code": other(code)}
    with ThreadPoolExecutor(10) as pool:
        got = list(pool.map(lambda _: client().post("/api/auth/login/code", json=bad).status_code, range(20)))
    assert got.count(400) <= 4 and 200 not in got, got


def test_reenviar_anula_el_anterior_y_tiene_limite(persona):
    email, password, _ = persona
    c, r = step_one(email, password)
    first, first_code = r.json()["code"]["challenge"], last_code(email)
    ch = c.post("/api/auth/login/code/resend", json={"challenge": first}).json()["challenge"]
    assert c.post("/api/auth/login/code", json={"challenge": first, "code": first_code}).status_code == 410
    for _ in range(3):
        ch = c.post("/api/auth/login/code/resend", json={"challenge": ch}).json()["challenge"]
    assert c.post("/api/auth/login/code/resend", json={"challenge": ch}).status_code == 429
    assert c.post("/api/auth/login/code", json={"challenge": ch, "code": last_code(email)}).status_code == 200


def test_cambiar_la_clave_anula_el_codigo_pendiente(persona):
    email, password, session = persona
    c, r = step_one(email, password)
    ch, code = r.json()["code"]["challenge"], last_code(email)
    r = session.post("/api/auth/password", json={"current_password": password, "new_password": "Clave-nueva-2026"})
    assert r.status_code == 200
    assert c.post("/api/auth/login/code", json={"challenge": ch, "code": code}).status_code == 410


def test_un_codigo_para_activar_no_sirve_para_entrar(owner):
    email, temp, _ = add_member(owner)
    ch = login(email, temp).post("/api/auth/email-code/start").json()["challenge"]
    r = client().post("/api/auth/login/code", json={"challenge": ch, "code": last_code(email)})
    assert r.status_code == 410


def test_apagarlo_pide_la_contrasena_y_el_superadmin_no_puede(persona, admin):
    email, password, session = persona
    assert session.post("/api/auth/email-code/disable", json={"password": "otra"}).status_code == 400
    assert session.post("/api/auth/email-code/disable", json={"password": password}).json()["email_code"] == "off"
    assert step_one(email, password)[1].json()["me"] is not None
    assert admin.post("/api/auth/email-code/disable", json={"password": PASSWORD}).status_code == 409


def test_produccion_no_arranca_sin_correo_salvo_a_proposito(monkeypatch):
    for name in ("SMTP_HOST", "SMTP_PORT", "SMTP_SECURITY", "LOGIN_CODE"):
        monkeypatch.delenv(name, raising=False)
    with pytest.raises(ValueError, match="SMTP_HOST"):
        Settings(**SAFE)
    with pytest.raises(ValueError, match="sin cifrar"):
        Settings(**SAFE, smtp_host="smtp.x.test", smtp_security="none")
    assert Settings(**SAFE, login_code="off").login_code_active is False
    assert Settings(**SAFE, smtp_host="smtp.x.test").login_code_active is True
