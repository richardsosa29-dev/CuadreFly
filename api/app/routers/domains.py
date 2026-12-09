"""Dominio propio de cada tienda: resolver el host (público), pedirlo (panel) y aprobarlo (superadmin).

El flujo completo está en app/domains.py; el HTTPS con Cloudflare for SaaS, en docs/DESPLIEGUE.md.
"""

from datetime import UTC, datetime
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Query, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from .. import ratelimit
from ..config import settings
from ..domains import DomainError, check_dns, normalize_host, validate_domain
from ..models import AuditEvent, Tenant
from ..tenancy import MANAGERS, PanelTenant
from .admin import Session, Superadmin

router = APIRouter(tags=["dominios"])

DomainStatus = Literal["pending", "active", "rejected"]
_ONLY_MANAGERS = "Solo el dueño o el gerente pueden cambiar el dominio de la tienda."
_TAKEN = HTTPException(status.HTTP_409_CONFLICT, "Ese dominio ya lo usa otra tienda de CuadreFly.")
_NOT_FOUND = HTTPException(status.HTTP_404_NOT_FOUND, "No hay ninguna tienda en este dominio.")
_CHECKS_PER_WINDOW = 20
_CHECK_WINDOW_SECONDS = 10 * 60


# --- Público ---------------------------------------------------------------------


class Resolved(BaseModel):
    slug: str


@router.get("/api/public/domains/resolve", response_model=Resolved)
async def resolve(session: Session, response: Response, host: str = Query(max_length=260)) -> Resolved:
    """Qué tienda vive en este host. Solo dominios aprobados de tiendas abiertas al público."""
    domain = normalize_host(host)
    tenant = (
        await session.execute(select(Tenant).where(Tenant.custom_domain == domain, Tenant.domain_status == "active"))
    ).scalar_one_or_none()
    if tenant is None or tenant.status in ("suspended", "onboarding"):
        raise _NOT_FOUND
    # Corto: si se aprueba, se quita o se suspende, el cambio llega pronto.
    response.headers["Cache-Control"] = "public, max-age=300"
    return Resolved(slug=tenant.slug)


# --- Panel -----------------------------------------------------------------------


class DomainOut(BaseModel):
    domain: str | None
    status: DomainStatus | None
    note: str | None
    dns_ok: bool | None
    checked_at: datetime | None
    approved_at: datetime | None
    # Lo que el dueño necesita para el paso del CNAME.
    target: str
    default_url: str
    # Último mensaje de la comprobación (solo justo después de comprobar).
    check_message: str | None = None


class DomainIn(BaseModel):
    domain: str = Field(max_length=260)


def _out(t: Tenant, check_message: str | None = None) -> DomainOut:
    return DomainOut(
        domain=t.custom_domain,
        status=t.domain_status,  # type: ignore[arg-type]
        note=t.domain_note,
        dns_ok=t.domain_dns_ok,
        checked_at=t.domain_checked_at,
        approved_at=t.domain_approved_at,
        target=settings.domain_target,
        default_url=f"https://{t.slug}.{settings.root_domain}",
        check_message=check_message,
    )


def _audit(session: Any, tenant: Tenant, actor: Any, action: str, data: dict[str, Any]) -> None:
    session.add(AuditEvent(tenant_id=tenant.id, actor_user_id=actor, action=action, data=data))


def _clear(t: Tenant) -> None:
    t.custom_domain = None
    t.domain_status = None
    t.domain_note = None
    t.domain_dns_ok = None
    t.domain_checked_at = None
    t.domain_approved_at = None


async def _run_check(t: Tenant) -> str:
    assert t.custom_domain
    result = await check_dns(t.custom_domain)
    t.domain_dns_ok = result.ok
    t.domain_checked_at = datetime.now(UTC)
    return result.message


async def _limit_checks(t: Tenant) -> None:
    tries = await ratelimit.count(f"domain-check:{t.id}", _CHECK_WINDOW_SECONDS)
    if tries > _CHECKS_PER_WINDOW:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS, "Ya comprobamos muchas veces. Espera unos minutos y vuelve a intentar."
        )


@router.get("/api/panel/{slug}/settings/domain", response_model=DomainOut)
async def get_domain(ctx: PanelTenant) -> DomainOut:
    ctx.require_role(MANAGERS, _ONLY_MANAGERS)
    return _out(ctx.tenant)


@router.put("/api/panel/{slug}/settings/domain", response_model=DomainOut)
async def set_domain(ctx: PanelTenant, data: DomainIn) -> DomainOut:
    ctx.require_role(MANAGERS, _ONLY_MANAGERS)
    try:
        domain = validate_domain(data.domain)
    except DomainError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from None
    t = ctx.tenant
    if domain == t.custom_domain:
        return _out(t)
    taken = await ctx.session.execute(select(Tenant.id).where(Tenant.custom_domain == domain, Tenant.id != t.id))
    if taken.first():
        raise _TAKEN
    previous = t.custom_domain
    _clear(t)
    t.custom_domain = domain
    t.domain_status = "pending"  # un dominio nuevo siempre pasa por aprobación
    _audit(ctx.session, t, ctx.user_id, "domain.requested", {"domain": domain, "previous": previous})
    try:
        await ctx.session.commit()
    except IntegrityError:
        await ctx.session.rollback()
        raise _TAKEN from None
    return _out(t)


@router.delete("/api/panel/{slug}/settings/domain", response_model=DomainOut)
async def delete_domain(ctx: PanelTenant) -> DomainOut:
    ctx.require_role(MANAGERS, _ONLY_MANAGERS)
    t = ctx.tenant
    if t.custom_domain:
        _audit(ctx.session, t, ctx.user_id, "domain.removed", {"domain": t.custom_domain})
        _clear(t)
        await ctx.session.commit()
    return _out(t)


@router.post("/api/panel/{slug}/settings/domain/check", response_model=DomainOut)
async def check_domain(ctx: PanelTenant) -> DomainOut:
    ctx.require_role(MANAGERS, _ONLY_MANAGERS)
    t = ctx.tenant
    if not t.custom_domain:
        raise HTTPException(status.HTTP_409_CONFLICT, "Primero escribe tu dominio.")
    await _limit_checks(t)
    message = await _run_check(t)
    await ctx.session.commit()
    return _out(t, message)


# --- Superadmin ------------------------------------------------------------------


class DomainRow(DomainOut):
    slug: str
    name: str
    tenant_status: str


class DomainReview(BaseModel):
    status: DomainStatus
    note: str | None = Field(default=None, max_length=200)


def _row(t: Tenant, check_message: str | None = None) -> DomainRow:
    return DomainRow(**_out(t, check_message).model_dump(), slug=t.slug, name=t.name, tenant_status=t.status)


async def _tenant_with_domain(session: Any, slug: str) -> Tenant:
    tenant = (await session.execute(select(Tenant).where(Tenant.slug == slug.lower()))).scalar_one_or_none()
    if tenant is None or not tenant.custom_domain:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Esa tienda no tiene dominio propio.")
    return tenant


@router.get("/api/admin/domains", response_model=list[DomainRow])
async def list_domains(_: Superadmin, session: Session) -> list[DomainRow]:
    tenants = (
        (await session.execute(select(Tenant).where(Tenant.custom_domain.is_not(None)).order_by(Tenant.name)))
        .scalars()
        .all()
    )
    # Primero lo que espera revisión.
    order = {"pending": 0, "active": 1, "rejected": 2}
    return [_row(t) for t in sorted(tenants, key=lambda t: order.get(t.domain_status or "", 3))]


@router.post("/api/admin/domains/{slug}/check", response_model=DomainRow)
async def admin_check(_: Superadmin, session: Session, slug: str) -> DomainRow:
    t = await _tenant_with_domain(session, slug)
    message = await _run_check(t)
    await session.commit()
    return _row(t, message)


@router.patch("/api/admin/domains/{slug}", response_model=DomainRow)
async def review_domain(admin: Superadmin, session: Session, slug: str, data: DomainReview) -> DomainRow:
    t = await _tenant_with_domain(session, slug)
    note = (data.note or "").strip() or None
    if data.status == "rejected" and not note:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Escribe por qué se rechaza, para que el dueño lo vea.")
    _audit(
        session,
        t,
        admin.id,
        "domain.reviewed",
        {"domain": t.custom_domain, "from": t.domain_status, "to": data.status, "note": note},
    )
    t.domain_status = data.status
    t.domain_note = note if data.status == "rejected" else None
    t.domain_approved_at = datetime.now(UTC) if data.status == "active" else None
    await session.commit()
    return _row(t)
