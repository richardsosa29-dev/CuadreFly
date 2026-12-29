"""Código de verificación por correo: segundo paso del ingreso al panel.

- 6 dígitos al azar que vencen en 10 minutos y sirven una sola vez.
- 5 códigos equivocados bloquean esa cuenta 15 minutos, aunque se pidan códigos nuevos.
- Como máximo 5 envíos cada 15 minutos, para no llenar el buzón de nadie.
- En Redis solo queda el hash del código. Si la contraseña cambia, los códigos pendientes no sirven.
"""

import hashlib
import hmac
import secrets
import uuid
from dataclasses import dataclass
from typing import Literal

from fastapi import HTTPException, status

from . import events, ratelimit
from .config import settings
from .mail import MailError, send_mail
from .models import User

CODE_MINUTES = 10
MAX_FAILS = 5
MAX_SENDS = 5
WINDOW_SECONDS = 15 * 60

Purpose = Literal["login", "enable"]

LOCKED = HTTPException(
    status.HTTP_429_TOO_MANY_REQUESTS, "Demasiados códigos equivocados. Espera 15 minutos e intenta de nuevo."
)
EXPIRED = HTTPException(status.HTTP_410_GONE, "Ese código venció o ya se usó. Pide uno nuevo.")


@dataclass
class Pending:
    user_id: uuid.UUID
    purpose: str
    code_hash: str
    password_mark: str


def required_for(user: User) -> bool:
    return settings.login_code_active and (user.is_superadmin or user.email_code_enabled)


def _hash(challenge: str, code: str) -> str:
    return hmac.new(settings.jwt_secret.encode(), f"{challenge}:{code}".encode(), hashlib.sha256).hexdigest()


def _password_mark(user: User) -> str:
    return hashlib.sha256(user.password_hash.encode()).hexdigest()


async def start(user: User, purpose: Purpose) -> str:
    """Crea un código, lo envía y devuelve el identificador del intento."""
    if await ratelimit.current(f"codefail:{user.id}") >= MAX_FAILS:
        raise LOCKED
    if await ratelimit.count(f"codesend:{user.id}", WINDOW_SECONDS) > MAX_SENDS:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS, "Ya te enviamos varios códigos. Espera 15 minutos e intenta de nuevo."
        )
    challenge, code = secrets.token_urlsafe(24), f"{secrets.randbelow(1_000_000):06d}"
    value = f"{user.id}|{purpose}|{_hash(challenge, code)}|{_password_mark(user)}"
    try:
        await events.redis().set(f"code:{challenge}", value, ex=CODE_MINUTES * 60)
    except Exception as exc:  # noqa: BLE001 - Redis caído
        raise ratelimit._DOWN from exc
    try:
        await send_mail(
            user.email,
            "Tu código para entrar a CuadreFly",
            f"Hola, {user.full_name}:\n\nTu código es: {code}\n\n"
            f"Vence en {CODE_MINUTES} minutos y sirve una sola vez.\n\n"
            "No se lo des a nadie: el equipo de CuadreFly nunca te lo va a pedir.\n"
            "Si no fuiste tú, alguien conoce tu contraseña: cámbiala cuanto antes.\n",
        )
    except MailError as exc:
        await ratelimit.clear(f"code:{challenge}")
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, "No pudimos enviarte el código. Intenta de nuevo en un minuto."
        ) from exc
    return challenge


async def load(challenge: str, purpose: Purpose) -> Pending:
    try:
        raw = await events.redis().get(f"code:{challenge}")
    except Exception as exc:  # noqa: BLE001
        raise ratelimit._DOWN from exc
    if not raw:
        raise EXPIRED
    user_id, saved_purpose, code_hash, mark = raw.split("|")
    if saved_purpose != purpose:
        raise EXPIRED
    return Pending(uuid.UUID(user_id), saved_purpose, code_hash, mark)


async def discard(challenge: str) -> bool:
    """Borra el código. True si todavía existía: así, de dos usos a la vez, solo uno gana."""
    try:
        return bool(await events.redis().delete(f"code:{challenge}"))
    except Exception as exc:  # noqa: BLE001
        raise ratelimit._DOWN from exc


async def verify(challenge: str, code: str, pending: Pending, user: User) -> None:
    """Comprueba y gasta el código, o lanza el error que corresponde."""
    if not user.is_active or not hmac.compare_digest(pending.password_mark, _password_mark(user)):
        await discard(challenge)
        raise EXPIRED
    # Se cuenta antes de comparar: muchos intentos a la vez no se saltan el límite.
    fails_key = f"codefail:{user.id}"
    tries = await ratelimit.count(fails_key, WINDOW_SECONDS)
    if tries > MAX_FAILS:
        await discard(challenge)
        raise LOCKED
    if not hmac.compare_digest(pending.code_hash, _hash(challenge, code)):
        if tries == MAX_FAILS:
            await discard(challenge)
            raise LOCKED
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "El código no es correcto. Revísalo e intenta de nuevo.")
    if not await discard(challenge):
        raise EXPIRED
    await ratelimit.clear(fails_key)
    await ratelimit.clear(f"codesend:{user.id}")
