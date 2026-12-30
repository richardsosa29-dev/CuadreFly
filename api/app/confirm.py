"""Lo que mueve dinero o cambia a dónde llega pide otra vez la contraseña del dueño."""

import uuid

from fastapi import HTTPException, status

from . import ratelimit
from .models import User
from .security import verify_password
from .tenancy import TenantContext

# A propósito sin el superadmin: el dinero es de la tienda y CuadreFly no lo toca.
OWNER = frozenset({"owner"})


async def confirm_owner(ctx: TenantContext, password: str, detail: str) -> uuid.UUID:
    """Solo el dueño y con su contraseña: una sesión abierta en la caja no alcanza."""
    ctx.require_role(OWNER, detail)
    assert ctx.user_id is not None
    key = f"payout:clave:{ctx.user_id}"
    if await ratelimit.count(key, 15 * 60) > 5:  # se cuenta antes de comparar
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Demasiados intentos. Espera 15 minutos.")
    user = await ctx.session.get(User, ctx.user_id)
    if user is None or not verify_password(password, user.password_hash):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Esa no es tu contraseña.")
    await ratelimit.clear(key)
    return ctx.user_id
