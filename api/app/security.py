"""Contraseñas y sesiones del panel.

Sesión: al entrar, la API pone una cookie `cf_session` HttpOnly (el JavaScript de la página no la
puede leer, así que un script inyectado no se la lleva), SameSite=Lax y Secure fuera de la laptop.
La cookie lleva un JWT firmado con un id de sesión (`jti`) que además vive en Redis: «Salir» lo borra
y la sesión deja de servir al instante, aunque alguien hubiera copiado la cookie. Cambiar o
restablecer la contraseña, o quitarle el acceso a alguien, cierra sus otras sesiones.

Como el navegador manda la cookie solo, toda petición que cambia algo debe traer además la cabecera
`X-Requested-With: cuadrefly`. Una página de otro sitio no puede ponerla sin permiso CORS (que la API
no da), y así no puede hacer acciones a nombre de quien tiene la sesión abierta (CSRF).
"""

import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated

import jwt
from fastapi import Depends, HTTPException, Request, Response, status
from pwdlib import PasswordHash
from sqlalchemy.ext.asyncio import AsyncSession

from . import events
from .config import settings
from .db import get_session
from .models import User

_hasher = PasswordHash.recommended()  # Argon2id
_ALGO = "HS256"

COOKIE_NAME = "cf_session"
CSRF_HEADER = "x-requested-with"
CSRF_VALUE = "cuadrefly"
_SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}

PASSWORD_MIN = 10
# Una contraseña temporal (alta o restablecida) solo sirve para entrar y cambiarla, por poco tiempo.
TEMP_PASSWORD_HOURS = 72

# Sin letras ni números que se confundan al dictarla (0/O, 1/l/I).
_PASSWORD_ALPHABET = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def temp_password() -> str:
    """Contraseña temporal para una cuenta nueva o restablecida; se muestra una vez."""
    return "".join(secrets.choice(_PASSWORD_ALPHABET) for _ in range(12))


def set_temp_password(user: User, password: str) -> None:
    """Guarda (con hash) una contraseña temporal que vence y obliga a cambiarla al entrar."""
    user.password_hash = hash_password(password)
    user.must_change_password = True
    user.temp_password_expires_at = datetime.now(UTC) + timedelta(hours=TEMP_PASSWORD_HOURS)


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password: str, password_hash: str) -> bool:
    return _hasher.verify(password, password_hash)


# Hash de una clave al azar: si el correo no existe se verifica contra este, para que la respuesta
# tarde lo mismo y no delate qué correos tienen cuenta.
_DUMMY_HASH = _hasher.hash(uuid.uuid4().hex)


def burn_password_check(password: str) -> None:
    _hasher.verify(password, _DUMMY_HASH)


# --- Sesiones ----------------------------------------------------------------------------------

_UNAUTHORIZED = HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Tu sesión venció. Vuelve a entrar.")
_REDIS_DOWN = HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Estamos con un problema momentáneo. Intenta en un minuto.")


def _ttl_seconds() -> int:
    return settings.jwt_ttl_minutes * 60


async def create_session(user_id: uuid.UUID) -> str:
    """Abre una sesión y devuelve el token que va en la cookie."""
    jti = secrets.token_urlsafe(24)
    now = datetime.now(UTC)
    payload = {"sub": str(user_id), "jti": jti, "iat": now, "exp": now + timedelta(seconds=_ttl_seconds())}
    try:
        r = events.redis()
        await r.set(f"session:{jti}", str(user_id), ex=_ttl_seconds())
        await r.sadd(f"user_sessions:{user_id}", jti)
        await r.expire(f"user_sessions:{user_id}", _ttl_seconds())
    except Exception as exc:  # noqa: BLE001 - sin Redis no se abren sesiones
        raise _REDIS_DOWN from exc
    return jwt.encode(payload, settings.jwt_secret, algorithm=_ALGO)


async def revoke_session(jti: str | None) -> None:
    if not jti:
        return
    try:
        await events.redis().delete(f"session:{jti}")
    except Exception:  # noqa: BLE001 - la cookie igual se borra
        pass


async def revoke_user_sessions(user_id: uuid.UUID, keep_jti: str | None = None) -> None:
    """Cierra todas las sesiones de un usuario (menos `keep_jti`, la de quien hace el cambio)."""
    try:
        r = events.redis()
        key = f"user_sessions:{user_id}"
        for jti in await r.smembers(key):
            jti = jti.decode() if isinstance(jti, bytes) else jti
            if jti != keep_jti:
                await r.delete(f"session:{jti}")
                await r.srem(key, jti)
    except Exception as exc:  # noqa: BLE001
        raise _REDIS_DOWN from exc


def set_session_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=_ttl_seconds(),
        httponly=True,
        secure=not settings.is_dev,
        samesite="lax",
        path="/api",
    )


def clear_session_cookie(response: Response) -> None:
    response.delete_cookie(COOKIE_NAME, path="/api", httponly=True, secure=not settings.is_dev, samesite="lax")


def _decode(token: str) -> tuple[uuid.UUID, str] | None:
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=[_ALGO])
        return uuid.UUID(payload["sub"]), str(payload["jti"])
    except (jwt.PyJWTError, KeyError, ValueError):
        return None


def session_jti(request: Request) -> str | None:
    decoded = _decode(request.cookies.get(COOKIE_NAME, ""))
    return decoded[1] if decoded else None


async def current_user(request: Request, session: Annotated[AsyncSession, Depends(get_session)]) -> User:
    if request.method not in _SAFE_METHODS and request.headers.get(CSRF_HEADER) != CSRF_VALUE:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Solicitud no válida. Recarga la página e intenta de nuevo.")
    decoded = _decode(request.cookies.get(COOKIE_NAME, ""))
    if decoded is None:
        raise _UNAUTHORIZED
    user_id, jti = decoded
    try:
        stored = await events.redis().get(f"session:{jti}")
    except Exception as exc:  # noqa: BLE001
        raise _REDIS_DOWN from exc
    stored = stored.decode() if isinstance(stored, bytes) else stored
    if stored != str(user_id):
        raise _UNAUTHORIZED  # cerrada con «Salir», por cambio de contraseña o vencida
    user = await session.get(User, user_id)
    if user is None or not user.is_active:
        raise _UNAUTHORIZED
    return user


CurrentUser = Annotated[User, Depends(current_user)]
