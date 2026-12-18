"""«Continuar con Google» en el panel.

El navegador recibe de Google un token firmado (ID token) y lo manda a la API. Aquí se verifica con
las llaves públicas de Google: la firma, que sea para nuestra app (`aud` = GOOGLE_CLIENT_ID), que lo
emita Google (`iss`), que no haya vencido y que el correo esté verificado. Solo entra quien ya tiene
cuenta: Google no crea usuarios (el acceso lo da el dueño en Equipo o el superadmin).
"""

import asyncio
from functools import lru_cache

import jwt

from .config import settings

GOOGLE_CERTS = "https://www.googleapis.com/oauth2/v3/certs"
GOOGLE_ISSUERS = ("accounts.google.com", "https://accounts.google.com")


class GoogleTokenError(Exception):
    pass


@lru_cache
def _jwks() -> jwt.PyJWKClient:
    # Guarda las llaves en memoria y solo vuelve a pedirlas cuando Google las rota.
    return jwt.PyJWKClient(GOOGLE_CERTS, cache_keys=True, lifespan=6 * 3600)


def _verify(credential: str, client_id: str) -> str:
    try:
        key = _jwks().get_signing_key_from_jwt(credential).key
        claims = jwt.decode(
            credential,
            key,
            algorithms=["RS256"],
            audience=client_id,
            options={"require": ["exp", "iat", "aud", "iss", "email"]},
            leeway=30,
        )
    except jwt.PyJWTError as exc:
        raise GoogleTokenError(str(exc)) from exc
    if claims.get("iss") not in GOOGLE_ISSUERS:
        raise GoogleTokenError("emisor desconocido")
    if claims.get("email_verified") is not True:
        raise GoogleTokenError("correo sin verificar")
    return str(claims["email"]).strip().lower()


async def verified_email(credential: str) -> str:
    """El correo verificado de la cuenta de Google, o GoogleTokenError."""
    if not settings.google_client_id:
        raise GoogleTokenError("Google no está configurado")
    return await asyncio.to_thread(_verify, credential, settings.google_client_id)
