"""Pruebas de la API contra el ambiente de pruebas (docker-compose.test.yml).

Hablan por HTTP con la app real (nginx + API), como lo haría el navegador, y usan la base del
ambiente de pruebas para preparar casos que no se pueden provocar desde fuera (una contraseña
temporal vencida, por ejemplo). Requieren el seed cargado.
"""

import os
import re
import uuid

import httpx
import pytest

BASE_URL = os.environ.get("BASE_URL", "http://web")
PASSWORD = os.environ["SEED_PASSWORD"]
MAIL_URL = os.environ.get("MAIL_URL", "http://correo:8025")
CSRF = {"X-Requested-With": "cuadrefly"}


def client() -> httpx.Client:
    return httpx.Client(base_url=BASE_URL, headers=CSRF, timeout=20)


def login(email: str, password: str = PASSWORD) -> httpx.Client:
    c = client()
    r = c.post("/api/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    if pending := r.json()["code"]:  # el superadmin, o quien activó el código por correo
        r = c.post("/api/auth/login/code", json={"challenge": pending["challenge"], "code": last_code(email)})
        assert r.status_code == 200, r.text
    return c


def last_code(email: str) -> str:
    """El código del último correo que recibió esa persona en el buzón de prueba."""
    found = httpx.get(f"{MAIL_URL}/api/v1/search", params={"query": f'to:"{email}"', "limit": 1}).json()["messages"]
    assert found, f"no llegó ningún correo a {email}"
    text = httpx.get(f"{MAIL_URL}/api/v1/message/{found[0]['ID']}").json()["Text"]
    return re.search(r"código es: (\d{6})", text).group(1)


@pytest.fixture
def owner() -> httpx.Client:
    return login("dueno@laesquina.test")


@pytest.fixture
def admin() -> httpx.Client:
    return login("admin@cuadrefly.test")


def unique_email(prefix: str = "prueba") -> str:
    return f"{prefix}.{uuid.uuid4().hex[:10]}@laesquina.test"


def add_member(owner: httpx.Client, role: str = "kitchen") -> tuple[str, str, str]:
    """Agrega a alguien al equipo de La Esquina. Devuelve (correo, contraseña temporal, id de membresía)."""
    email = unique_email(role)
    r = owner.post("/api/panel/laesquina/team", json={"email": email, "full_name": "Persona Prueba", "role": role})
    assert r.status_code == 201, r.text
    body = r.json()
    return email, body["temp_password"], body["member"]["id"]
