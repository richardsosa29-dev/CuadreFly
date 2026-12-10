import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated

import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pwdlib import PasswordHash
from sqlalchemy.ext.asyncio import AsyncSession

from .config import settings
from .db import get_session
from .models import User

_hasher = PasswordHash.recommended()
_bearer = HTTPBearer(auto_error=False)
_ALGO = "HS256"


# Sin letras ni números que se confundan al dictarla (0/O, 1/l/I).
_PASSWORD_ALPHABET = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def temp_password() -> str:
    """Contraseña temporal para una cuenta nueva o restablecida; se muestra una vez."""
    return "".join(secrets.choice(_PASSWORD_ALPHABET) for _ in range(12))


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password: str, password_hash: str) -> bool:
    return _hasher.verify(password, password_hash)


# Hash de una clave al azar: si el correo no existe se verifica contra este, para que la respuesta
# tarde lo mismo y no delate qué correos tienen cuenta.
_DUMMY_HASH = _hasher.hash(uuid.uuid4().hex)


def burn_password_check(password: str) -> None:
    _hasher.verify(password, _DUMMY_HASH)


def create_access_token(user_id: uuid.UUID) -> str:
    now = datetime.now(UTC)
    payload = {"sub": str(user_id), "iat": now, "exp": now + timedelta(minutes=settings.jwt_ttl_minutes)}
    return jwt.encode(payload, settings.jwt_secret, algorithm=_ALGO)


_UNAUTHORIZED = HTTPException(
    status_code=status.HTTP_401_UNAUTHORIZED,
    detail="Tu sesión venció. Vuelve a entrar.",
    headers={"WWW-Authenticate": "Bearer"},
)


async def user_from_token(session: AsyncSession, token: str) -> User | None:
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=[_ALGO])
        user_id = uuid.UUID(payload["sub"])
    except (jwt.PyJWTError, KeyError, ValueError):
        return None
    user = await session.get(User, user_id)
    return user if user is not None and user.is_active else None


async def current_user(
    creds: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> User:
    if creds is None:
        raise _UNAUTHORIZED
    user = await user_from_token(session, creds.credentials)
    if user is None:
        raise _UNAUTHORIZED
    return user


CurrentUser = Annotated[User, Depends(current_user)]
