"""Ingreso al panel (dueño, personal y superadmin). La verificación en dos pasos llega después de la demo."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..models import User
from ..security import CurrentUser, create_access_token, hash_password, verify_password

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
    stores: list[StoreAccess]


class PasswordChange(BaseModel):
    current_password: str = Field(max_length=200)
    new_password: str = Field(min_length=10, max_length=200)


class LoginOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    me: MeOut


def _me(user: User) -> MeOut:
    return MeOut(
        email=user.email,
        full_name=user.full_name,
        is_superadmin=user.is_superadmin,
        must_change_password=user.must_change_password,
        stores=[
            StoreAccess(slug=m.tenant.slug, name=m.tenant.name, brand_color=m.tenant.brand_color, role=m.role)
            for m in sorted(user.memberships, key=lambda m: m.tenant.name)
        ],
    )


@router.post("/login", response_model=LoginOut)
async def login(data: LoginIn, session: Annotated[AsyncSession, Depends(get_session)]) -> LoginOut:
    user = (
        await session.execute(select(User).where(func.lower(User.email) == data.email.strip().lower()))
    ).scalar_one_or_none()
    if user is None or not user.is_active or not verify_password(data.password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Correo o contraseña incorrectos.")
    return LoginOut(access_token=create_access_token(user.id), me=_me(user))


@router.get("/me", response_model=MeOut)
async def me(user: CurrentUser) -> MeOut:
    return _me(user)


@router.post("/password", response_model=MeOut)
async def change_password(
    data: PasswordChange, user: CurrentUser, session: Annotated[AsyncSession, Depends(get_session)]
) -> MeOut:
    if not verify_password(data.current_password, user.password_hash):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "La contraseña actual no es correcta.")
    if data.new_password == data.current_password:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "La nueva contraseña debe ser distinta de la actual.")
    user.password_hash = hash_password(data.new_password)
    user.must_change_password = False
    await session.commit()
    return _me(user)
