"""«Mi tienda» → R4 Conecta: cargar las credenciales de la tienda, probarlas y encender el Pago Móvil en línea.

Hay dos secretos y van en sentidos contrarios:
- el token Commerce lo da R4: firma lo que la tienda le pide. Una vez guardado no se vuelve a mostrar;
- el token de avisos lo creamos nosotros y el dueño se lo da a R4: con él reconocemos sus avisos.
"""

import logging
import re
import secrets
import uuid
from datetime import datetime, timedelta

from fastapi import APIRouter, HTTPException, Response, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select

from .. import ratelimit
from ..config import settings
from ..confirm import OWNER, confirm_owner
from ..crypto import decrypt, encrypt, mask, token_hash
from ..hours import TZ
from ..models import AuditEvent, Order, R4Credentials, RiderPayout
from ..orders import format_phone, normalize_phone
from ..plans import has, require
from ..r4.adapter import R4Adapter
from ..tenancy import MANAGERS, PanelTenant, TenantContext

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/panel/{slug}/settings/r4", tags=["R4 Conecta"])

_ONLY_OWNER = "Solo el dueño de la tienda cambia su conexión con R4."
_PLAN = "El Pago Móvil verificado con R4 viene con el plan Crece."
_NOT_YET = HTTPException(status.HTTP_409_CONFLICT, "Primero guarda los datos de R4 de tu tienda.")
RIF_RE = re.compile(r"^([VEJPG])(\d{8})(\d)$")


class R4Out(BaseModel):
    connected: bool
    simulated: bool  # la demo: no habla con R4 de verdad
    can_edit: bool
    has_plan: bool
    online: bool  # la tienda cobra con Pago Móvil en línea
    commerce_token: str | None  # enmascarado
    commerce_phone: str | None
    rif: str | None
    last_event_at: datetime | None
    urls: list[str]  # lo que se le da a R4
    server_ip: str | None


async def _cred(ctx: TenantContext, lock: bool = False) -> R4Credentials | None:
    stmt = ctx.select(R4Credentials)
    return (await ctx.session.execute(stmt.with_for_update() if lock else stmt)).scalar_one_or_none()


async def _out(ctx: TenantContext) -> R4Out:
    cred = await _cred(ctx)
    simulated = settings.r4_mode == "simulator"
    # Una credencial de la demo no cuenta como conexión en el servidor de verdad.
    real = cred is not None and (simulated or cred.environment != "simulator")
    return R4Out(
        connected=real,
        simulated=simulated,
        can_edit=ctx.role in OWNER,
        has_plan=has(ctx.tenant, "online_payment"),
        online=real and ctx.tenant.payment_mode == "r4",
        commerce_token=mask(decrypt(cred.commerce_token_enc)) if real and cred else None,
        commerce_phone=format_phone(cred.commerce_phone) if real and cred else None,
        rif=ctx.tenant.rif,
        last_event_at=cred.last_event_at if real and cred else None,
        urls=[f"https://{settings.root_domain}/{path}" for path in ("R4consulta", "R4notifica", "SIMF")],
        server_ip=settings.server_public_ip,
    )


def _audit(ctx: TenantContext, action: str, **data: object) -> None:
    ctx.session.add(AuditEvent(tenant_id=ctx.tenant_id, actor_user_id=ctx.user_id, action=action, data=data))


async def _no_payouts_waiting(ctx: TenantContext) -> None:
    """Con otro token no se podría preguntar por los abonos que ya salieron."""
    waiting = await ctx.session.execute(
        select(func.count()).where(
            RiderPayout.tenant_id == ctx.tenant_id, RiderPayout.status.in_(("approved", "processing"))
        )
    )
    if waiting.scalar_one():
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Hay abonos a motorizados esperando al banco. Ciérralos en Caja y vuelve a intentar."
        )


@router.get("", response_model=R4Out)
async def get_r4(ctx: PanelTenant) -> R4Out:
    ctx.require_role(MANAGERS, "La conexión con R4 la ven el dueño y el gerente.")
    return await _out(ctx)


class R4In(BaseModel):
    password: str = Field(max_length=200)
    # Vacío: se queda el que ya está guardado.
    commerce_token: str | None = Field(default=None, max_length=500)
    commerce_phone: str = Field(max_length=20)
    rif: str = Field(max_length=20)

    @field_validator("commerce_token")
    @classmethod
    def _token(cls, v: str | None) -> str | None:
        v = (v or "").strip()
        if v and (len(v) < 16 or not v.isascii() or not v.isprintable() or " " in v):
            raise ValueError("Ese token Commerce está incompleto. Cópialo tal como te lo dio R4.")
        return v or None

    @field_validator("commerce_phone")
    @classmethod
    def _phone(cls, v: str) -> str:
        found = normalize_phone(v)
        if found is None or found.startswith("582"):
            raise ValueError("Escribe el celular afiliado al Pago Móvil del comercio, por ejemplo 0412-555-1234")
        return found

    @field_validator("rif")
    @classmethod
    def _rif(cls, v: str) -> str:
        found = RIF_RE.match(re.sub(r"[\s.-]", "", v).upper())
        if found is None:
            raise ValueError("Escribe el RIF completo, por ejemplo J-40123456-7")
        return "-".join(found.groups())


@router.put("", response_model=R4Out)
async def save_r4(ctx: PanelTenant, data: R4In) -> R4Out:
    await confirm_owner(ctx, data.password, _ONLY_OWNER)
    require(ctx.tenant, "online_payment", _PLAN)
    simulated = settings.r4_mode == "simulator"
    cred = await _cred(ctx, lock=True)
    fresh = cred is None or (not simulated and cred.environment == "simulator")
    if fresh and data.commerce_token is None and not simulated:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Pega el token Commerce que te dio R4.")
    if cred is None:
        cred = ctx.add(R4Credentials())
    if fresh:
        _new_notice_token(cred)
        ctx.tenant.payment_mode = "whatsapp"  # se enciende aparte, cuando R4 ya manda avisos
    changed = fresh or data.commerce_token is not None
    if changed:
        if not fresh:
            await _no_payouts_waiting(ctx)
        # La demo es pública y su llave de cifrado también: un token real no se guarda ahí.
        token = secrets.token_hex(32) if simulated else data.commerce_token
        assert token is not None
        cred.commerce_token_enc = encrypt(token)
        cred.environment = settings.r4_mode
    cred.commerce_phone = data.commerce_phone
    cred.commerce_rif = ctx.tenant.rif = data.rif
    _audit(ctx, "r4.saved", new=fresh, token_changed=changed)
    await ctx.session.commit()
    return await _out(ctx)


def _new_notice_token(cred: R4Credentials) -> str:
    token = str(uuid.uuid4())
    cred.uuid_token_enc, cred.uuid_token_hash = encrypt(token), token_hash(token)
    cred.last_event_at = None
    return token


class PasswordIn(BaseModel):
    password: str = Field(max_length=200)


class NoticeTokenIn(PasswordIn):
    renew: bool = False


class NoticeToken(BaseModel):
    token: str


@router.post("/notice-token", response_model=NoticeToken)
async def notice_token(ctx: PanelTenant, data: NoticeTokenIn, response: Response) -> NoticeToken:
    """El token que el dueño le da a R4 para sus avisos. Renovarlo corta los avisos hasta que R4 ponga el nuevo."""
    response.headers["Cache-Control"] = "no-store"
    await confirm_owner(ctx, data.password, _ONLY_OWNER)
    cred = await _cred(ctx, lock=True)
    if cred is None:
        raise _NOT_YET
    if data.renew:
        token = _new_notice_token(cred)
        ctx.tenant.payment_mode = "whatsapp"
    else:
        token = decrypt(cred.uuid_token_enc)
    _audit(ctx, "r4.notice_token_renewed" if data.renew else "r4.notice_token_seen")
    await ctx.session.commit()
    return NoticeToken(token=token)


class TestOut(BaseModel):
    ok: bool
    message: str


@router.post("/test", response_model=TestOut)
async def test_connection(ctx: PanelTenant) -> TestOut:
    """Le pide a R4 la tasa BCV: comprueba el token, la firma y la IP sin mover dinero."""
    ctx.require_role(OWNER, _ONLY_OWNER)
    cred = await _cred(ctx)
    if cred is None or not (await _out(ctx)).connected:
        raise _NOT_YET
    if await ratelimit.count(f"r4:prueba:{ctx.tenant_id}", 600) > 10:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Ya probaste varias veces. Espera 10 minutos.")
    if settings.r4_mode == "simulator":
        return TestOut(ok=True, message="La conexión funciona (simulada: esta es la demo).")
    try:
        ok, message = await R4Adapter(decrypt(cred.commerce_token_enc)).check_connection(datetime.now(TZ).date())
    except Exception as exc:  # noqa: BLE001 - red, TLS o una respuesta que no es JSON
        log.warning("R4 no contestó la prueba de conexión (%s)", type(exc).__name__)
        ok, message = False, "R4 no contestó. Intenta en unos minutos."
    _audit(ctx, "r4.tested", ok=ok)
    await ctx.session.commit()
    return TestOut(ok=ok, message=message)


class OnlineIn(BaseModel):
    online: bool


@router.patch("/online", response_model=R4Out)
async def set_online(ctx: PanelTenant, data: OnlineIn) -> R4Out:
    """Cobrar con Pago Móvil en la tienda. Apagado, los pedidos salen por WhatsApp."""
    ctx.require_role(OWNER, _ONLY_OWNER)
    now = await _out(ctx)
    if data.online:
        require(ctx.tenant, "online_payment", _PLAN)
        if not now.connected:
            raise _NOT_YET
        if now.last_event_at is None and not now.simulated:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "Todavía no nos llega ningún aviso de R4: los pagos no se confirmarían solos. Haz primero el Pago Móvil de prueba.",
            )
    if data.online != now.online:
        ctx.tenant.payment_mode = "r4" if data.online else "whatsapp"
        _audit(ctx, "r4.online" if data.online else "r4.offline")
        await ctx.session.commit()
    return await _out(ctx)


@router.post("/disconnect", response_model=R4Out)
async def disconnect(ctx: PanelTenant, data: PasswordIn) -> R4Out:
    await confirm_owner(ctx, data.password, _ONLY_OWNER)
    cred = await _cred(ctx, lock=True)
    if cred is None:
        raise _NOT_YET
    await _no_payouts_waiting(ctx)
    # Sin el token, el pago de alguien que está pagando ahora no tendría a dónde llegar.
    still = datetime.now(TZ) - timedelta(minutes=settings.r4_match_grace_minutes)
    paying = await ctx.session.execute(
        select(func.count()).where(
            Order.tenant_id == ctx.tenant_id,
            Order.status == "pending_payment",
            Order.rate_locked_until >= still,
        )
    )
    if paying.scalar_one():
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Hay clientes pagando en este momento. Apaga el cobro en línea, espera unos 20 minutos y desconecta.",
        )
    ctx.tenant.payment_mode = "whatsapp"
    await ctx.session.delete(cred)
    _audit(ctx, "r4.disconnected")
    await ctx.session.commit()
    return await _out(ctx)
