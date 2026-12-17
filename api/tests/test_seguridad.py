"""Sesión, roles, contraseñas y límites de intentos."""

import asyncio
from datetime import UTC, datetime, timedelta

from sqlalchemy import select, update

from app.db import SessionLocal
from app.models import User

from .conftest import BASE_URL, CSRF, PASSWORD, add_member, client, login, unique_email


# --- 1. Los permisos los decide el servidor, no el navegador -----------------------------------

def test_dueno_no_entra_al_superadmin(owner):
    assert owner.get("/api/admin/tenants").status_code == 403
    r = owner.post("/api/admin/tenants", json={"name": "Hack", "slug": "hack", "owner_name": "Yo Mismo",
                                                "owner_email": "yo@hack.test"})
    assert r.status_code == 403


def test_superadmin_si_entra(admin):
    assert admin.get("/api/admin/tenants").status_code == 200


def test_me_no_se_puede_falsear(owner):
    """El panel solo muestra lo que la API dice: no hay forma de marcarse superadmin."""
    assert owner.get("/api/auth/me").json()["is_superadmin"] is False
    # Ni una cabecera ni un parámetro cambian el puesto.
    r = owner.get("/api/admin/tenants", headers={"X-Superadmin": "true"}, params={"is_superadmin": "true"})
    assert r.status_code == 403


def test_puestos_del_personal():
    cocina = login("cocina@laesquina.test")
    caja = login("caja@laesquina.test")
    assert cocina.get("/api/panel/laesquina/summary").status_code == 403
    assert cocina.get("/api/panel/laesquina/payments").status_code == 403
    assert cocina.get("/api/panel/laesquina/team").status_code == 403
    assert caja.get("/api/panel/laesquina/payments").status_code == 200
    assert caja.get("/api/panel/laesquina/summary").status_code == 403
    assert caja.get("/api/panel/laesquina/team").status_code == 403


def test_una_tienda_no_ve_otra():
    otro = login("dueno@brasaypan.test")
    assert otro.get("/api/panel/laesquina/summary").status_code == 404
    assert otro.get("/api/panel/laesquina/team").status_code == 404


# --- 3. Sesión en cookie HttpOnly que se cierra de verdad ---------------------------------------

def test_login_pone_cookie_httponly_y_no_devuelve_token():
    c = client()
    r = c.post("/api/auth/login", json={"email": "dueno@laesquina.test", "password": PASSWORD})
    assert r.status_code == 200
    assert "access_token" not in r.json()
    cookie = r.headers["set-cookie"].lower()
    assert "cf_session=" in cookie and "httponly" in cookie and "samesite=lax" in cookie and "path=/api" in cookie


def test_sin_cookie_no_hay_sesion():
    assert client().get("/api/auth/me").status_code == 401
    import httpx
    r = httpx.get(BASE_URL + "/api/auth/me", headers={"Authorization": "Bearer cualquier-cosa"})
    assert r.status_code == 401


def test_salir_invalida_la_cookie_aunque_la_copien(owner):
    copied = dict(owner.cookies)
    assert owner.post("/api/auth/logout").status_code == 204
    assert owner.get("/api/auth/me").status_code == 401
    thief = client()
    thief.cookies.update(copied)
    assert thief.get("/api/auth/me").status_code == 401


def test_csrf_sin_cabecera_se_rechaza(owner):
    import httpx
    bare = httpx.Client(base_url=BASE_URL, cookies=owner.cookies, timeout=20)
    assert bare.post("/api/panel/laesquina/live-ticket").status_code == 403
    assert bare.post("/api/auth/login", json={"email": "dueno@laesquina.test", "password": PASSWORD}).status_code == 403
    assert owner.post("/api/panel/laesquina/live-ticket").status_code == 200


def test_cookie_falsificada_no_sirve():
    c = client()
    c.cookies.set("cf_session", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.firma-falsa", path="/api")
    assert c.get("/api/auth/me").status_code == 401


# --- 4. Límite de intentos de ingreso ----------------------------------------------------------

def test_login_se_bloquea_tras_5_intentos(owner):
    email, temp, _ = add_member(owner)
    c = client()
    for _ in range(5):
        assert c.post("/api/auth/login", json={"email": email, "password": "equivocada"}).status_code == 401
    # Al sexto, ni la contraseña correcta entra: hay que esperar 15 minutos.
    r = c.post("/api/auth/login", json={"email": email, "password": temp})
    assert r.status_code == 429


def test_correo_inexistente_responde_igual():
    r = client().post("/api/auth/login", json={"email": unique_email("nadie"), "password": "x" * 12})
    assert r.status_code == 401 and r.json()["detail"] == "Correo o contraseña incorrectos."


# --- 2 y 5. Contraseña temporal (un solo uso, vence) y contraseñas seguras ---------------------

def test_clave_temporal_un_solo_uso_y_cambio_obligatorio(owner):
    email, temp, _ = add_member(owner)
    c = login(email, temp)
    assert c.get("/api/auth/me").json()["must_change_password"] is True
    corta = c.post("/api/auth/password", json={"current_password": temp, "new_password": "corta123"})
    assert corta.status_code == 422  # menos de 10 caracteres
    correo = c.post("/api/auth/password", json={"current_password": temp, "new_password": email})
    assert correo.status_code == 400
    nueva = "Una-clave-segura-2026"
    assert c.post("/api/auth/password", json={"current_password": temp, "new_password": nueva}).status_code == 200
    assert c.get("/api/auth/me").json()["must_change_password"] is False
    # La temporal ya no sirve.
    assert client().post("/api/auth/login", json={"email": email, "password": temp}).status_code == 401
    assert client().post("/api/auth/login", json={"email": email, "password": nueva}).status_code == 200


def test_clave_temporal_vencida(owner):
    email, temp, _ = add_member(owner)

    async def expire() -> None:
        async with SessionLocal() as s:
            await s.execute(
                update(User).where(User.email == email).values(temp_password_expires_at=datetime.now(UTC) - timedelta(minutes=1))
            )
            await s.commit()

    asyncio.run(expire())
    r = client().post("/api/auth/login", json={"email": email, "password": temp})
    assert r.status_code == 401 and "venció" in r.json()["detail"]


def test_cambiar_clave_cierra_las_otras_sesiones(owner):
    email, temp, _ = add_member(owner)
    telefono, computadora = login(email, temp), login(email, temp)
    nueva = "Otra-clave-segura-2026"
    assert computadora.post("/api/auth/password", json={"current_password": temp, "new_password": nueva}).status_code == 200
    assert computadora.get("/api/auth/me").status_code == 200
    assert telefono.get("/api/auth/me").status_code == 401


def test_restablecer_o_quitar_cierra_su_sesion(owner):
    email, temp, member_id = add_member(owner)
    persona = login(email, temp)
    r = owner.post(f"/api/panel/laesquina/team/{member_id}/reset-password")
    assert r.status_code == 200
    assert persona.get("/api/auth/me").status_code == 401
    persona = login(email, r.json()["temp_password"])
    assert owner.delete(f"/api/panel/laesquina/team/{member_id}").status_code == 204
    assert persona.get("/api/auth/me").status_code == 401


def test_cambiar_clave_tiene_limite_de_intentos(owner):
    email, temp, _ = add_member(owner)
    c = login(email, temp)
    for _ in range(5):
        r = c.post("/api/auth/password", json={"current_password": "adivinando", "new_password": "Algo-largo-123"})
        assert r.status_code == 400
    r = c.post("/api/auth/password", json={"current_password": temp, "new_password": "Algo-largo-123"})
    assert r.status_code == 429


def test_contrasenas_guardadas_con_hash():
    async def hashes() -> list[str]:
        async with SessionLocal() as s:
            return list((await s.execute(select(User.password_hash))).scalars())

    values = asyncio.run(hashes())
    assert values and all(h.startswith("$argon2id$") for h in values)
    assert PASSWORD not in values
