"""Ingreso al panel (dueño, personal y superadmin). La sesión va en una cookie HttpOnly: ver security.py."""

import hashlib
import secrets
from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import login_codes, ratelimit
from ..config import settings
from ..db import get_session
from ..google_auth import GoogleTokenError, verified_email
from ..models import User
from ..security import (
    PASSWORD_MIN,
    CurrentUser,
    burn_password_check,
    clear_session_cookie,
    create_session,
    hash_password,
    revoke_session,
    revoke_user_sessions,
    session_jti,
    set_session_cookie,
    verify_password,
)

router = APIRouter(prefix="/api/auth", tags=["ingreso"])


class LoginIn(BaseModel):
    email: str = Field(max_length=254)
    password: str = Field(max_length=200)


class StoreAccess(BaseModel):
    slug: str
    name: str
    brand_color: str
    role: str


class MeOut(BaseModel):
    email: str
    full_name: str
    is_superadmin: bool
    must_change_password: bool
    # Código por correo al entrar: obligatorio, activado, apagado o sin servicio de correo.
    email_code: Literal["required", "on", "off", "unavailable"]
    stores: list[StoreAccess]


class PasswordChange(BaseModel):
    current_password: str = Field(max_length=200)
    new_password: str = Field(min_length=PASSWORD_MIN, max_length=200)


class CodeOut(BaseModel):
    challenge: str
    email: str
    minutes: int = login_codes.CODE_MINUTES


class LoginOut(BaseModel):
    """`me` si ya entró; `code` si falta el código que se envió por correo (todavía no hay sesión)."""

    me: MeOut | None = None
    code: CodeOut | None = None


def _email_code_state(user: User) -> Literal["required", "on", "off", "unavailable"]:
    if not settings.login_code_active:
        return "unavailable"
    if user.is_superadmin:
        return "required"
    return "on" if user.email_code_enabled else "off"


def _check_origin(request: Request) -> None:
    """Que otra página no pueda abrir una sesión a nombre de alguien (login CSRF)."""
    if request.headers.get("x-requested-with") != "cuadrefly":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Solicitud no válida. Recarga la página e intenta de nuevo.")


def _me(user: User) -> MeOut:
    return MeOut(
        email=user.email,
        full_name=user.full_name,
        is_superadmin=user.is_superadmin,
        must_change_password=user.must_change_password,
        email_code=_email_code_state(user),
        stores=[
            StoreAccess(slug=m.tenant.slug, name=m.tenant.name, brand_color=m.tenant.brand_color, role=m.role)
            for m in sorted(user.memberships, key=lambda m: m.tenant.name)
        ],
    )


LOGIN_WINDOW_SECONDS = 15 * 60
_TOO_MANY = HTTPException(
    status.HTTP_429_TOO_MANY_REQUESTS, "Demasiados intentos fallidos. Espera 15 minutos e intenta de nuevo."
)


@router.post("/login", response_model=LoginOut)
async def login(
    data: LoginIn, request: Request, response: Response, session: Annotated[AsyncSession, Depends(get_session)]
) -> LoginOut:
    _check_origin(request)
    email = data.email.strip().lower()
    email_key = f"login:email:{hashlib.sha256(email.encode()).hexdigest()}"
    ip_key = f"login:ip:{ratelimit.client_ip(request)}"
    if (
        await ratelimit.current(email_key) >= settings.login_tries_per_email
        or await ratelimit.current(ip_key) >= settings.login_tries_per_ip
    ):
        raise _TOO_MANY

    user = (await session.execute(select(User).where(func.lower(User.email) == email))).scalar_one_or_none()
    if user is None:
        burn_password_check(data.password)  # misma demora que con un correo real
        ok = False
    else:
        ok = verify_password(data.password, user.password_hash) and user.is_active
    if not ok or user is None:
        await ratelimit.count(email_key, LOGIN_WINDOW_SECONDS)
        await ratelimit.count(ip_key, LOGIN_WINDOW_SECONDS)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Correo o contraseña incorrectos.")
    if (
        user.must_change_password
        and user.temp_password_expires_at is not None
        and user.temp_password_expires_at < datetime.now(UTC)
    ):
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            "Tu contraseña temporal venció. Pide una nueva a quien te dio acceso.",
        )
    await ratelimit.clear(email_key)
    response.headers["Cache-Control"] = "no-store"
    if login_codes.required_for(user):
        return LoginOut(code=CodeOut(challenge=await login_codes.start(user, "login"), email=user.email))
    set_session_cookie(response, await create_session(user.id))
    return LoginOut(me=_me(user))


class CodeIn(BaseModel):
    challenge: str = Field(min_length=20, max_length=64)
    code: str = Field(pattern=r"^\d{6}$")


class ChallengeIn(BaseModel):
    challenge: str = Field(min_length=20, max_length=64)


async def _pending_user(challenge: str, session: AsyncSession) -> tuple[login_codes.Pending, User]:
    pending = await login_codes.load(challenge, "login")
    user = await session.get(User, pending.user_id)
    if user is None:
        raise login_codes.EXPIRED
    return pending, user


@router.post("/login/code", response_model=LoginOut)
async def login_code(
    data: CodeIn, request: Request, response: Response, session: Annotated[AsyncSession, Depends(get_session)]
) -> LoginOut:
    """Segundo paso: con el código del correo se abre la sesión."""
    _check_origin(request)
    pending, user = await _pending_user(data.challenge, session)
    await login_codes.verify(data.challenge, data.code, pending, user)
    set_session_cookie(response, await create_session(user.id))
    response.headers["Cache-Control"] = "no-store"
    return LoginOut(me=_me(user))


@router.post("/login/code/resend", response_model=CodeOut)
async def resend_login_code(
    data: ChallengeIn, request: Request, session: Annotated[AsyncSession, Depends(get_session)]
) -> CodeOut:
    _check_origin(request)
    _, user = await _pending_user(data.challenge, session)
    challenge = await login_codes.start(user, "login")
    await login_codes.discard(data.challenge)  # el código anterior deja de servir
    return CodeOut(challenge=challenge, email=user.email)


@router.post("/email-code/start", response_model=CodeOut)
async def start_email_code(user: CurrentUser) -> CodeOut:
    """Para activar el código hay que confirmar uno: así nadie queda afuera por un correo mal escrito."""
    if not settings.login_code_active:
        raise HTTPException(status.HTTP_409_CONFLICT, "El envío de correos todavía no está configurado.")
    return CodeOut(challenge=await login_codes.start(user, "enable"), email=user.email)


@router.post("/email-code/confirm", response_model=MeOut)
async def confirm_email_code(
    data: CodeIn, user: CurrentUser, session: Annotated[AsyncSession, Depends(get_session)]
) -> MeOut:
    pending = await login_codes.load(data.challenge, "enable")
    if pending.user_id != user.id:
        raise login_codes.EXPIRED
    await login_codes.verify(data.challenge, data.code, pending, user)
    user.email_code_enabled = True
    await session.commit()
    return _me(user)


class DisableCode(BaseModel):
    password: str = Field(max_length=200)


@router.post("/email-code/disable", response_model=MeOut)
async def disable_email_code(
    data: DisableCode, user: CurrentUser, session: Annotated[AsyncSession, Depends(get_session)]
) -> MeOut:
    """Apagarlo pide la contraseña: con una sesión abierta ajena no alcanza."""
    if user.is_superadmin:
        raise HTTPException(status.HTTP_409_CONFLICT, "Para el superadmin el código es obligatorio.")
    tries_key = f"pwchange:{user.id}"
    if await ratelimit.current(tries_key) >= settings.login_tries_per_email:
        raise _TOO_MANY
    if not verify_password(data.password, user.password_hash):
        await ratelimit.count(tries_key, LOGIN_WINDOW_SECONDS)
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "La contraseña no es correcta.")
    await ratelimit.clear(tries_key)
    user.email_code_enabled = False
    await session.commit()
    return _me(user)


class AuthOptions(BaseModel):
    google_client_id: str | None


@router.get("/options", response_model=AuthOptions)
async def auth_options() -> AuthOptions:
    """Qué formas de entrar ofrece la pantalla de ingreso."""
    return AuthOptions(google_client_id=settings.google_client_id or None)


class GoogleIn(BaseModel):
    credential: str = Field(min_length=20, max_length=4096)


# Sin código por correo: Google ya comprobó que la persona controla ese buzón.
@router.post("/google", response_model=LoginOut)
async def login_google(
    data: GoogleIn, request: Request, response: Response, session: Annotated[AsyncSession, Depends(get_session)]
) -> LoginOut:
    _check_origin(request)
    if not settings.google_client_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "El ingreso con Google no está activo.")
    ip_key = f"login:ip:{ratelimit.client_ip(request)}"
    if await ratelimit.current(ip_key) >= settings.login_tries_per_ip:
        raise _TOO_MANY
    try:
        email = await verified_email(data.credential)
    except GoogleTokenError:
        await ratelimit.count(ip_key, LOGIN_WINDOW_SECONDS)
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Google no confirmó tu cuenta. Intenta de nuevo.") from None
    user = (await session.execute(select(User).where(func.lower(User.email) == email))).scalar_one_or_none()
    if user is None or not user.is_active:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            f"{email} no tiene acceso a ningún panel. Pide al dueño del restaurante que te agregue en Equipo.",
        )
    if user.must_change_password:
        # Entró con Google: la contraseña temporal deja de servir y no hace falta cambiarla.
        user.password_hash = hash_password(secrets.token_urlsafe(32))
        user.must_change_password = False
        user.temp_password_expires_at = None
        await session.commit()
    set_session_cookie(response, await create_session(user.id))
    response.headers["Cache-Control"] = "no-store"
    return LoginOut(me=_me(user))


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(request: Request, response: Response) -> Response:
    """Cierra esta sesión en el servidor y borra la cookie. Funciona aunque la sesión ya haya vencido."""
    await revoke_session(session_jti(request))
    clear_session_cookie(response)
    response.status_code = status.HTTP_204_NO_CONTENT
    return response


@router.get("/me", response_model=MeOut)
async def me(user: CurrentUser) -> MeOut:
    return _me(user)


@router.post("/password", response_model=MeOut)
async def change_password(
    data: PasswordChange,
    user: CurrentUser,
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> MeOut:
    # Con una sesión robada no se puede adivinar la contraseña actual a fuerza de intentos.
    tries_key = f"pwchange:{user.id}"
    if await ratelimit.current(tries_key) >= settings.login_tries_per_email:
        raise _TOO_MANY
    if not verify_password(data.current_password, user.password_hash):
        await ratelimit.count(tries_key, LOGIN_WINDOW_SECONDS)
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "La contraseña actual no es correcta.")
    if data.new_password == data.current_password:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "La nueva contraseña debe ser distinta de la actual.")
    if data.new_password.strip().lower() in {user.email.lower(), user.email.split("@")[0].lower()}:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "La contraseña no puede ser tu correo.")
    user.password_hash = hash_password(data.new_password)
    user.must_change_password = False
    user.temp_password_expires_at = None
    await session.commit()
    await ratelimit.clear(tries_key)
    # Las demás sesiones abiertas (otro teléfono, otra computadora) se cierran.
    await revoke_user_sessions(user.id, keep_jti=session_jti(request))
    return _me(user)
