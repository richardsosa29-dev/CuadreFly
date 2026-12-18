"""«Continuar con Google»: la verificación del token, sin hablar con Google (llave de prueba)."""

import asyncio
import time
from types import SimpleNamespace

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa

from app import google_auth
from app.config import settings

CLIENT_ID = "123-prueba.apps.googleusercontent.com"
KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
OTHER_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)


def token(key=KEY, **overrides) -> str:
    now = int(time.time())
    claims = {
        "iss": "https://accounts.google.com",
        "aud": CLIENT_ID,
        "email": "Dueno@LaEsquina.test",
        "email_verified": True,
        "iat": now,
        "exp": now + 600,
        **overrides,
    }
    return jwt.encode(claims, key, algorithm="RS256", headers={"kid": "prueba"})


@pytest.fixture(autouse=True)
def google_de_prueba(monkeypatch):
    monkeypatch.setattr(settings, "google_client_id", CLIENT_ID)
    fake = SimpleNamespace(get_signing_key_from_jwt=lambda _t: SimpleNamespace(key=KEY.public_key()))
    monkeypatch.setattr(google_auth, "_jwks", lambda: fake)


def verify(t: str) -> str:
    return asyncio.run(google_auth.verified_email(t))


def test_token_valido_da_el_correo_en_minusculas():
    assert verify(token()) == "dueno@laesquina.test"


@pytest.mark.parametrize(
    "bad",
    [
        {"aud": "otra-app.apps.googleusercontent.com"},
        {"iss": "https://evil.example.com"},
        {"email_verified": False},
        {"exp": int(time.time()) - 3600},
    ],
)
def test_tokens_rechazados(bad):
    with pytest.raises(google_auth.GoogleTokenError):
        verify(token(**bad))


def test_firma_de_otra_llave_se_rechaza():
    with pytest.raises(google_auth.GoogleTokenError):
        verify(token(key=OTHER_KEY))


def test_sin_configurar_no_verifica(monkeypatch):
    monkeypatch.setattr(settings, "google_client_id", None)
    with pytest.raises(google_auth.GoogleTokenError):
        verify(token())
