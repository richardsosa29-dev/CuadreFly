"""Zona de contacto de la página de venta: guarda las solicitudes y el superadmin las atiende.

Contra el spam: la cabecera X-Requested-With (otra página no la puede poner), un campo trampa que
las personas no ven (`website`: si viene lleno es un robot y se responde como si nada) y un máximo
de solicitudes por IP por hora.
"""

import re
import uuid
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select

from .. import ratelimit
from ..config import settings
from ..models import ContactRequest
from ..orders import normalize_phone
from .admin import Session, Superadmin

router = APIRouter(tags=["contacto"])

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class ContactIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    business: str = Field(min_length=2, max_length=120)
    phone: str = Field(max_length=20)
    city: str | None = Field(default=None, max_length=80)
    email: str | None = Field(default=None, max_length=254)
    message: str | None = Field(default=None, max_length=1000)
    website: str | None = Field(default=None, max_length=200)  # trampa para robots

    @field_validator("name", "business")
    @classmethod
    def _text(cls, v: str) -> str:
        v = " ".join(v.split())
        if len(v) < 2:
            raise ValueError("Escribe al menos 2 letras.")
        return v

    @field_validator("city", "message")
    @classmethod
    def _optional(cls, v: str | None) -> str | None:
        return (v.strip() or None) if v is not None else None

    @field_validator("phone")
    @classmethod
    def _phone(cls, v: str) -> str:
        phone = normalize_phone(v)
        if phone is None:
            raise ValueError("Escribe un WhatsApp venezolano, por ejemplo 0412-555-1234.")
        return phone

    @field_validator("email")
    @classmethod
    def _email(cls, v: str | None) -> str | None:
        if v is None or not v.strip():
            return None
        v = v.strip().lower()
        if not EMAIL_RE.match(v):
            raise ValueError("Escribe un correo válido o déjalo vacío.")
        return v


class ContactRow(BaseModel):
    id: uuid.UUID
    name: str
    business: str
    city: str | None
    phone: str
    email: str | None
    message: str | None
    status: str
    created_at: datetime


class ContactPatch(BaseModel):
    status: Literal["new", "done"]


@router.post("/api/public/contact", status_code=status.HTTP_201_CREATED)
async def send_contact(data: ContactIn, request: Request, session: Session) -> dict[str, bool]:
    if request.headers.get("x-requested-with") != "cuadrefly":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Solicitud no válida. Recarga la página e intenta de nuevo.")
    if data.website:
        return {"ok": True}  # robot: no se guarda y no se le avisa
    tries = await ratelimit.count(f"contact:ip:{ratelimit.client_ip(request)}", 3600)
    if tries > settings.contact_tries_per_hour:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Ya recibimos tus datos. Te escribimos pronto.")
    session.add(
        ContactRequest(
            name=data.name,
            business=data.business,
            city=data.city,
            phone=data.phone,
            email=data.email,
            message=data.message,
        )
    )
    await session.commit()
    return {"ok": True}


@router.get("/api/admin/contacts", response_model=list[ContactRow], tags=["superadmin"])
async def list_contacts(_: Superadmin, session: Session) -> list[ContactRow]:
    rows = (
        await session.execute(select(ContactRequest).order_by(ContactRequest.created_at.desc()).limit(300))
    ).scalars()
    return [ContactRow.model_validate(r, from_attributes=True) for r in rows]


@router.patch("/api/admin/contacts/{contact_id}", response_model=ContactRow, tags=["superadmin"])
async def update_contact(_: Superadmin, session: Session, contact_id: uuid.UUID, data: ContactPatch) -> ContactRow:
    row = await session.get(ContactRequest, contact_id)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Esa solicitud no existe.")
    row.status = data.status
    await session.commit()
    return ContactRow.model_validate(row, from_attributes=True)
