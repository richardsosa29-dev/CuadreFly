"""Modelo de datos de CuadreFly.

Regla de oro: toda tabla de un comercio lleva `tenant_id` y se consulta a través de
`TenantContext` (app/tenancy.py), que agrega el filtro. Los montos van en céntimos enteros.
"""

import uuid
from datetime import date, datetime, time
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    SmallInteger,
    String,
    Text,
    Time,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, declared_attr, mapped_column, relationship

from .db import Base


def _uuid_pk() -> Mapped[uuid.UUID]:
    return mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)


class Timestamps:
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class TenantScoped:
    """Marca una tabla como propia de un comercio."""

    @declared_attr
    def tenant_id(cls) -> Mapped[uuid.UUID]:
        return mapped_column(
            UUID(as_uuid=True), ForeignKey("tenants.id", ondelete="CASCADE"), index=True, nullable=False
        )


# --- Plataforma -----------------------------------------------------------------


class Tenant(Timestamps, Base):
    __tablename__ = "tenants"

    id: Mapped[uuid.UUID] = _uuid_pk()
    slug: Mapped[str] = mapped_column(String(63), unique=True)
    name: Mapped[str] = mapped_column(String(120))
    tagline: Mapped[str | None] = mapped_column(String(160))
    cuisine: Mapped[str | None] = mapped_column(String(60))
    logo_url: Mapped[str | None] = mapped_column(String(500))
    cover_url: Mapped[str | None] = mapped_column(String(500))
    brand_color: Mapped[str] = mapped_column(String(7), default="#F05A2B")
    # Diseño de la tienda: carta | mostrador | brasa | vitrina (web/src/store/templates.ts)
    template: Mapped[str] = mapped_column(String(20), default="carta", server_default="carta")

    whatsapp: Mapped[str | None] = mapped_column(String(20))
    address: Mapped[str | None] = mapped_column(String(300))
    city: Mapped[str | None] = mapped_column(String(80))

    # Datos fiscales
    rif: Mapped[str | None] = mapped_column(String(20))
    legal_name: Mapped[str | None] = mapped_column(String(160))

    # esencial | pro | completo: Arranque, Crece y Cadena (app/plans.py)
    plan: Mapped[str] = mapped_column(String(20), default="esencial")
    # trial | active | payment_due | suspended | onboarding
    status: Mapped[str] = mapped_column(String(20), default="trial")
    # whatsapp | r4
    payment_mode: Mapped[str] = mapped_column(String(20), default="whatsapp")

    # Reglas de operación
    accepting_orders: Mapped[bool] = mapped_column(Boolean, default=True)
    # El cliente da un código de 4 dígitos al recibir, y sin él el motorizado no puede cerrar la entrega.
    delivery_pin_enabled: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    delivery_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    pickup_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    scheduling_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    prep_minutes: Mapped[int] = mapped_column(SmallInteger, default=25)
    min_order_usd_cents: Mapped[int] = mapped_column(Integer, default=0)
    free_delivery_from_usd_cents: Mapped[int | None] = mapped_column(Integer)

    # Pedidos programados: franjas de N minutos, con capacidad por franja.
    slot_minutes: Mapped[int] = mapped_column(SmallInteger, default=30, server_default="30")
    slot_capacity: Mapped[int] = mapped_column(SmallInteger, default=6, server_default="6")
    schedule_days_ahead: Mapped[int] = mapped_column(SmallInteger, default=3, server_default="3")

    # Lo que la tienda retiene al motorizado por entrega: none | percent (centésimas de %) | fixed (céntimos de $)
    rider_commission_kind: Mapped[str] = mapped_column(String(10), default="none", server_default="none")
    rider_commission_value: Mapped[int] = mapped_column(Integer, default=0, server_default="0")

    next_order_number: Mapped[int] = mapped_column(Integer, default=1)

    # Dominio propio (pedidos.mirestaurante.com), además de <slug>.<dominio raíz>. Ver app/domains.py.
    custom_domain: Mapped[str | None] = mapped_column(String(253), unique=True)
    # pending (pedido por el dueño) | active (aprobado: abre la tienda) | rejected
    domain_status: Mapped[str | None] = mapped_column(String(20))
    domain_note: Mapped[str | None] = mapped_column(String(200))  # por qué se rechazó
    # Última comprobación del CNAME: None si nunca se comprobó.
    domain_dns_ok: Mapped[bool | None] = mapped_column(Boolean)
    domain_checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    domain_approved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class User(Timestamps, Base):
    __tablename__ = "users"

    id: Mapped[uuid.UUID] = _uuid_pk()
    email: Mapped[str] = mapped_column(String(254), unique=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    full_name: Mapped[str] = mapped_column(String(120))
    is_superadmin: Mapped[bool] = mapped_column(Boolean, default=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    totp_secret: Mapped[str | None] = mapped_column(String(64))
    # Cuenta creada con contraseña temporal: debe cambiarla al entrar.
    must_change_password: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    # Hasta cuándo sirve la contraseña temporal (None: la contraseña es propia y no vence).
    temp_password_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Pide un código por correo al entrar. Al superadmin se le pide siempre (login_codes.py).
    email_code_enabled: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")

    memberships: Mapped[list["Membership"]] = relationship(back_populates="user", lazy="selectin")


class Membership(TenantScoped, Timestamps, Base):
    __tablename__ = "memberships"
    __table_args__ = (UniqueConstraint("user_id", "tenant_id"),)

    id: Mapped[uuid.UUID] = _uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    # owner | manager | cashier | kitchen | rider
    role: Mapped[str] = mapped_column(String(20), default="owner")

    user: Mapped[User] = relationship(back_populates="memberships")
    tenant: Mapped[Tenant] = relationship(lazy="joined")


class ExchangeRate(Base):
    """Tasa BCV del día (global, no es de un comercio)."""

    __tablename__ = "exchange_rates"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    day: Mapped[date] = mapped_column(Date, unique=True)
    rate: Mapped[Decimal] = mapped_column(Numeric(14, 4))
    source: Mapped[str] = mapped_column(String(20), default="r4_mbbcv")
    fetched_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class ContactRequest(Base):
    """Solicitudes de la zona de contacto de la página de venta. Las atiende el equipo de CuadreFly."""

    __tablename__ = "contact_requests"

    id: Mapped[uuid.UUID] = _uuid_pk()
    name: Mapped[str] = mapped_column(String(120))
    business: Mapped[str] = mapped_column(String(120))
    city: Mapped[str | None] = mapped_column(String(80))
    phone: Mapped[str] = mapped_column(String(20))  # 58412…
    email: Mapped[str | None] = mapped_column(String(254))
    message: Mapped[str | None] = mapped_column(String(1000))
    status: Mapped[str] = mapped_column(String(20), default="new", server_default="new")  # new | done
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), index=True)


class AuditEvent(Base):
    """Accesos de soporte, cambios de plan, reembolsos y pagos a terceros."""

    __tablename__ = "audit_events"

    id: Mapped[uuid.UUID] = _uuid_pk()
    tenant_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("tenants.id", ondelete="SET NULL"), index=True
    )
    actor_user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    action: Mapped[str] = mapped_column(String(60))
    data: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


# --- Menú -----------------------------------------------------------------------


class Category(TenantScoped, Timestamps, Base):
    __tablename__ = "categories"

    id: Mapped[uuid.UUID] = _uuid_pk()
    name: Mapped[str] = mapped_column(String(80))
    position: Mapped[int] = mapped_column(Integer, default=0)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)


class Product(TenantScoped, Timestamps, Base):
    __tablename__ = "products"

    id: Mapped[uuid.UUID] = _uuid_pk()
    category_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("categories.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    description: Mapped[str | None] = mapped_column(Text)
    price_usd_cents: Mapped[int] = mapped_column(Integer)
    cost_usd_cents: Mapped[int | None] = mapped_column(Integer)
    image_url: Mapped[str | None] = mapped_column(String(500))
    is_available: Mapped[bool] = mapped_column(Boolean, default=True)
    # mas_pedido | nuevo | descuento | picante | vegetariano ...
    tags: Mapped[list[str]] = mapped_column(JSONB, default=list)
    position: Mapped[int] = mapped_column(Integer, default=0)

    option_groups: Mapped[list["OptionGroup"]] = relationship(
        order_by="OptionGroup.position", lazy="selectin", cascade="all, delete-orphan"
    )


class OptionGroup(TenantScoped, Base):
    __tablename__ = "option_groups"

    id: Mapped[uuid.UUID] = _uuid_pk()
    product_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("products.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(80))
    min_select: Mapped[int] = mapped_column(SmallInteger, default=0)
    max_select: Mapped[int] = mapped_column(SmallInteger, default=1)
    position: Mapped[int] = mapped_column(Integer, default=0)

    options: Mapped[list["Option"]] = relationship(
        order_by="Option.position", lazy="selectin", cascade="all, delete-orphan"
    )

    @property
    def required(self) -> bool:
        return self.min_select > 0


class Option(TenantScoped, Base):
    __tablename__ = "options"

    id: Mapped[uuid.UUID] = _uuid_pk()
    group_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("option_groups.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(80))
    price_delta_usd_cents: Mapped[int] = mapped_column(Integer, default=0)
    is_available: Mapped[bool] = mapped_column(Boolean, default=True)
    position: Mapped[int] = mapped_column(Integer, default=0)


# --- Promociones ----------------------------------------------------------------


class Coupon(TenantScoped, Timestamps, Base):
    __tablename__ = "coupons"
    __table_args__ = (UniqueConstraint("tenant_id", "code"),)

    id: Mapped[uuid.UUID] = _uuid_pk()
    code: Mapped[str] = mapped_column(String(40))  # siempre en mayúsculas
    # percent (value = %) | fixed (value = céntimos de $) | free_delivery
    kind: Mapped[str] = mapped_column(String(20))
    value: Mapped[int] = mapped_column(Integer, default=0)
    min_order_usd_cents: Mapped[int] = mapped_column(Integer, default=0)
    max_uses: Mapped[int | None] = mapped_column(Integer)
    uses: Mapped[int] = mapped_column(Integer, default=0)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)


# --- Entrega --------------------------------------------------------------------


class DeliveryZone(TenantScoped, Base):
    __tablename__ = "delivery_zones"

    id: Mapped[uuid.UUID] = _uuid_pk()
    name: Mapped[str] = mapped_column(String(80))
    fee_usd_cents: Mapped[int] = mapped_column(Integer, default=0)
    eta_minutes: Mapped[int] = mapped_column(SmallInteger, default=40)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    position: Mapped[int] = mapped_column(Integer, default=0)


class DeliveryPricing(TenantScoped, Timestamps, Base):
    """Delivery por GPS de un comercio. Sin fila, o con mode=zones, se cobra por zonas como siempre."""

    __tablename__ = "delivery_pricing"
    __table_args__ = (UniqueConstraint("tenant_id"),)

    id: Mapped[uuid.UUID] = _uuid_pk()
    # zones (tarifa de DeliveryZone) | route (tarifa por la ruta hasta el pin del cliente)
    mode: Mapped[str] = mapped_column(String(10), default="zones")
    store_lat: Mapped[float | None] = mapped_column(Float)
    store_lng: Mapped[float | None] = mapped_column(Float)
    store_h3: Mapped[str | None] = mapped_column(String(16))

    base_fee_usd_cents: Mapped[int] = mapped_column(Integer, default=150)
    min_fee_usd_cents: Mapped[int] = mapped_column(Integer, default=150)
    included_km: Mapped[Decimal] = mapped_column(Numeric(5, 2), default=Decimal("2"))
    cost_per_km_usd_cents: Mapped[int] = mapped_column(Integer, default=40)
    cost_per_min_usd_cents: Mapped[int] = mapped_column(Integer, default=3)
    max_delivery_radius_km: Mapped[Decimal] = mapped_column(Numeric(5, 2), default=Decimal("8"))
    commercial_subsidy_usd_cents: Mapped[int] = mapped_column(Integer, default=0)

    # Recargos en %. La lluvia la enciende el comercio; la noche va por reloj.
    rain_active: Mapped[bool] = mapped_column(Boolean, default=False)
    rain_surcharge_pct: Mapped[int] = mapped_column(SmallInteger, default=20)
    night_surcharge_pct: Mapped[int] = mapped_column(SmallInteger, default=0)
    night_from: Mapped[time] = mapped_column(Time, default=time(21, 0))
    night_to: Mapped[time] = mapped_column(Time, default=time(5, 0))
    # Alta demanda: desde cuántos pedidos activos cerca del destino, y hasta qué recargo.
    surge_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    surge_from_orders: Mapped[int] = mapped_column(SmallInteger, default=6)
    surge_max_pct: Mapped[int] = mapped_column(SmallInteger, default=50)

    # FeatureCollection de polígonos: blocked | surcharge | dead_zone (delivery_pricing.py)
    delivery_zones_geojson: Mapped[dict[str, Any]] = mapped_column(
        JSONB, default=lambda: {"type": "FeatureCollection", "features": []}
    )


class BusinessHours(TenantScoped, Base):
    __tablename__ = "business_hours"

    id: Mapped[uuid.UUID] = _uuid_pk()
    weekday: Mapped[int] = mapped_column(SmallInteger)  # 0 = lunes
    opens_at: Mapped[time] = mapped_column(Time)
    closes_at: Mapped[time] = mapped_column(Time)


# --- Clientes, pedidos y cobros -------------------------------------------------


class Customer(TenantScoped, Timestamps, Base):
    """Cliente final. Su cuenta es por comercio: no se comparte con otras tiendas."""

    __tablename__ = "customers"
    __table_args__ = (UniqueConstraint("tenant_id", "phone"),)

    id: Mapped[uuid.UUID] = _uuid_pk()
    name: Mapped[str] = mapped_column(String(120))
    phone: Mapped[str] = mapped_column(String(20))
    cedula: Mapped[str | None] = mapped_column(String(15))
    email: Mapped[str | None] = mapped_column(String(254))
    addresses: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, default=list)


class Order(TenantScoped, Timestamps, Base):
    __tablename__ = "orders"
    __table_args__ = (
        UniqueConstraint("tenant_id", "number"),
        Index("ix_orders_tenant_status", "tenant_id", "status"),
        # Conciliación del Pago Móvil: cédula + monto exacto en Bs.
        Index("ix_orders_reconcile", "tenant_id", "payer_cedula", "total_bs_cents"),
        # Demanda por hexágono de destino.
        Index("ix_orders_h3_dest", "tenant_id", "h3_dest", "created_at"),
        Index("ix_orders_rider", "rider_user_id", "status"),
        Index("ix_orders_delivered", "tenant_id", "delivered_at"),
    )

    id: Mapped[uuid.UUID] = _uuid_pk()
    number: Mapped[int] = mapped_column(Integer)
    customer_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("customers.id", ondelete="SET NULL"))

    # web | whatsapp | manual
    channel: Mapped[str] = mapped_column(String(20), default="web")
    # delivery | pickup
    fulfillment: Mapped[str] = mapped_column(String(20))
    # pending_payment | new | preparing | ready | on_the_way | delivered | cancelled
    status: Mapped[str] = mapped_column(String(20), default="pending_payment")
    scheduled_for: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    customer_name: Mapped[str] = mapped_column(String(120))
    customer_phone: Mapped[str] = mapped_column(String(20))
    delivery_zone_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("delivery_zones.id", ondelete="SET NULL")
    )
    address: Mapped[str | None] = mapped_column(Text)
    notes: Mapped[str | None] = mapped_column(Text)

    # pago_movil | debito_inmediato | whatsapp | efectivo
    payment_method: Mapped[str] = mapped_column(String(20))
    payer_cedula: Mapped[str | None] = mapped_column(String(15))
    coupon_code: Mapped[str | None] = mapped_column(String(40))

    subtotal_usd_cents: Mapped[int] = mapped_column(Integer)
    discount_usd_cents: Mapped[int] = mapped_column(Integer, default=0)
    delivery_fee_usd_cents: Mapped[int] = mapped_column(Integer, default=0)
    total_usd_cents: Mapped[int] = mapped_column(Integer)
    total_bs_cents: Mapped[int] = mapped_column(Integer)
    rate: Mapped[Decimal] = mapped_column(Numeric(14, 4))
    rate_locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    paid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    # Delivery por GPS (vacío en pick-up y en delivery por zonas)
    pickup_lat: Mapped[float | None] = mapped_column(Float)
    pickup_lng: Mapped[float | None] = mapped_column(Float)
    dropoff_lat: Mapped[float | None] = mapped_column(Float)
    dropoff_lng: Mapped[float | None] = mapped_column(Float)
    route_polyline: Mapped[dict[str, Any] | None] = mapped_column(JSONB)  # GeoJSON LineString
    distance_km: Mapped[Decimal | None] = mapped_column(Numeric(6, 2))
    duration_min: Mapped[int | None] = mapped_column(SmallInteger)
    h3_origin: Mapped[str | None] = mapped_column(String(16))
    h3_dest: Mapped[str | None] = mapped_column(String(16))
    pricing_breakdown_json: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    # Última posición del motorizado: solo mientras va en camino, se borra al entregar.
    driver_lat: Mapped[float | None] = mapped_column(Float)
    driver_lng: Mapped[float | None] = mapped_column(Float)
    driver_heading: Mapped[float | None] = mapped_column(Float)
    driver_updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    # Modo motorizado
    rider_user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL", name="fk_orders_rider_user_id")
    )
    # Sube al anular el enlace o reasignar: los enlaces con una versión anterior dejan de servir.
    rider_link_version: Mapped[int] = mapped_column(SmallInteger, default=0, server_default="0")
    # at_store | picked_up | on_the_way | arriving | delivered (tracking.py)
    delivery_stage: Mapped[str | None] = mapped_column(String(12))
    delivery_pin: Mapped[str | None] = mapped_column(String(4))
    delivery_note: Mapped[str | None] = mapped_column(String(300))
    # Con cuánto paga en efectivo: en $ o en Bs según el método.
    cash_tendered_cents: Mapped[int | None] = mapped_column(Integer)

    # Liquidación (settlement.py). `rider_id` es la ficha de quien entrega, tenga o no cuenta.
    rider_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("riders.id", ondelete="SET NULL", name="fk_orders_rider_id")
    )
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Tarifa de la ruta o la zona antes de subsidios y delivery gratis. Lo que pagó el cliente es delivery_fee.
    rider_gross_fee_usd_cents: Mapped[int | None] = mapped_column(Integer)
    # Estos dos se fijan al entregar.
    rider_commission_usd_cents: Mapped[int | None] = mapped_column(Integer)
    rider_net_earning_usd_cents: Mapped[int | None] = mapped_column(Integer)
    rider_tip_usd_cents: Mapped[int] = mapped_column(Integer, default=0, server_default="0")

    items: Mapped[list["OrderItem"]] = relationship(lazy="selectin", cascade="all, delete-orphan")


class OrderItem(TenantScoped, Base):
    __tablename__ = "order_items"

    id: Mapped[uuid.UUID] = _uuid_pk()
    order_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orders.id", ondelete="CASCADE"), index=True)
    product_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("products.id", ondelete="SET NULL"))
    # Copia del nombre, precio y opciones al momento del pedido.
    name: Mapped[str] = mapped_column(String(120))
    quantity: Mapped[int] = mapped_column(SmallInteger)
    unit_price_usd_cents: Mapped[int] = mapped_column(Integer)
    options: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, default=list)
    note: Mapped[str | None] = mapped_column(String(300))
    line_total_usd_cents: Mapped[int] = mapped_column(Integer)


class Payment(TenantScoped, Timestamps, Base):
    __tablename__ = "payments"
    __table_args__ = (UniqueConstraint("tenant_id", "method", "reference"),)

    id: Mapped[uuid.UUID] = _uuid_pk()
    order_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("orders.id", ondelete="SET NULL"), index=True)
    # pago_movil | debito_inmediato | manual
    method: Mapped[str] = mapped_column(String(20))
    # confirmed | unmatched | pending | failed | refunded
    status: Mapped[str] = mapped_column(String(20))
    amount_bs_cents: Mapped[int] = mapped_column(Integer)
    payer_cedula: Mapped[str | None] = mapped_column(String(15))
    payer_phone: Mapped[str | None] = mapped_column(String(20))
    payer_bank: Mapped[str | None] = mapped_column(String(4))
    reference: Mapped[str | None] = mapped_column(String(40))
    r4_event_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("r4_events.id", ondelete="SET NULL"))
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    matched_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


# --- Liquidación de motorizados ---------------------------------------------------


class RiderProfile(TenantScoped, Timestamps, Base):
    """Ficha de un motorizado en una tienda: alguien del equipo (`user_id`) o uno frecuente sin cuenta."""

    __tablename__ = "riders"
    __table_args__ = (UniqueConstraint("tenant_id", "user_id"),)

    id: Mapped[uuid.UUID] = _uuid_pk()
    user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    name: Mapped[str] = mapped_column(String(120))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    # JSON cifrado: {cedula, phone, bank_code}. Al panel solo sale enmascarado.
    payout_data_enc: Mapped[str | None] = mapped_column(Text)
    payout_data_changed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    payout_enabled: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    # None: la comisión de la tienda.
    commission_kind: Mapped[str | None] = mapped_column(String(10))
    commission_value: Mapped[int] = mapped_column(Integer, default=0, server_default="0")


class RiderLedgerEntry(TenantScoped, Base):
    """Un asiento del libro de un motorizado. La base impide editarlo o borrarlo (ver la migración)."""

    __tablename__ = "rider_ledger_entries"
    __table_args__ = (
        UniqueConstraint("tenant_id", "request_id"),
        CheckConstraint("(cash_currency IS NULL) = (cash_cents = 0)", name="ck_rider_ledger_cash"),
        Index("ix_rider_ledger_rider", "rider_id", "created_at"),
        # Un pago se descuenta una vez y, si falla, se devuelve una vez.
        Index(
            "uq_rider_ledger_payout_kind",
            "payout_id",
            "kind",
            unique=True,
            postgresql_where=text("kind IN ('payout', 'payout_reversal')"),
        ),
        # Una entrega se asienta una sola vez.
        Index(
            "uq_rider_ledger_order_kind",
            "order_id",
            "kind",
            unique=True,
            postgresql_where=text("order_id IS NOT NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = _uuid_pk()
    rider_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("riders.id", ondelete="CASCADE"))
    order_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("orders.id", ondelete="CASCADE"))
    payout_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("rider_payouts.id", ondelete="CASCADE", name="fk_rider_ledger_payout_id")
    )
    # delivery_earning | tip | cash_collected | cash_handover | cash_kept | cash_returned | adjustment
    # payout | payout_reversal
    kind: Mapped[str] = mapped_column(String(20))
    # Efecto en el saldo: + la tienda le debe, - él debe.
    amount_usd_cents: Mapped[int] = mapped_column(BigInteger)
    # Efecto en el efectivo que lleva encima, en su moneda (usd | bs) y su valor a la tasa del pedido.
    cash_currency: Mapped[str | None] = mapped_column(String(3))
    cash_cents: Mapped[int] = mapped_column(BigInteger, default=0, server_default="0")
    cash_value_usd_cents: Mapped[int] = mapped_column(BigInteger, default=0, server_default="0")
    # Solo en los ajustes: rain_bonus | goal_bonus | fuel_advance | other
    category: Mapped[str | None] = mapped_column(String(20))
    reason: Mapped[str | None] = mapped_column(String(300))
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    # Lo genera el navegador: un doble clic o un reintento no asienta dos veces.
    request_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class RiderPayoutBatch(TenantScoped, Timestamps, Base):
    """Pagos autorizados juntos, a una misma tasa (r4/payouts.py)."""

    __tablename__ = "rider_payout_batches"
    __table_args__ = (UniqueConstraint("tenant_id", "request_id"),)

    id: Mapped[uuid.UUID] = _uuid_pk()
    # draft | approved | processing | paid | failed | reversed | partial (sus pagos terminaron distinto)
    status: Mapped[str] = mapped_column(String(12), default="draft")
    exchange_rate_bcv: Mapped[Decimal | None] = mapped_column(Numeric(14, 4))
    rate_day: Mapped[date | None] = mapped_column(Date)
    request_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True))
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    approved_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    approved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class RiderPayout(TenantScoped, Timestamps, Base):
    __tablename__ = "rider_payouts"
    __table_args__ = (
        UniqueConstraint("batch_id", "rider_id"),
        CheckConstraint("amount_usd_cents > 0", name="ck_rider_payouts_positive"),
        Index("ix_rider_payouts_rider", "rider_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = _uuid_pk()
    batch_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("rider_payout_batches.id", ondelete="CASCADE"))
    rider_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("riders.id", ondelete="CASCADE"))
    # draft | approved | processing | paid | failed | reversed
    status: Mapped[str] = mapped_column(String(12), default="draft")
    amount_usd_cents: Mapped[int] = mapped_column(BigInteger)
    amount_ves_cents: Mapped[int | None] = mapped_column(BigInteger)
    # Copia de los datos a los que se paga: cambiar la ficha después no toca este pago.
    destination_enc: Mapped[str] = mapped_column(Text)
    # Sale de los asientos que cubre, así que el mismo dinero da siempre la misma clave.
    idempotency_key: Mapped[str | None] = mapped_column(String(40), unique=True)
    r4_operation_id: Mapped[str | None] = mapped_column(String(60))
    r4_reference: Mapped[str | None] = mapped_column(String(40))
    bank_response_code: Mapped[str | None] = mapped_column(String(20))
    bank_message: Mapped[str | None] = mapped_column(String(300))
    raw_response: Mapped[dict[str, Any] | None] = mapped_column(JSONB)  # sin datos personales
    review_note: Mapped[str | None] = mapped_column(String(300))  # algo que debe mirar una persona
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class RiderPayoutEntry(TenantScoped, Base):
    """Qué asientos cubre un pago. Un asiento no puede estar en dos pagos vivos."""

    __tablename__ = "rider_payout_entries"
    __table_args__ = (
        Index("ix_rider_payout_entries_payout", "payout_id"),
        Index("uq_rider_payout_entries_live", "entry_id", unique=True, postgresql_where=text("released_at IS NULL")),
    )

    id: Mapped[uuid.UUID] = _uuid_pk()
    payout_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("rider_payouts.id", ondelete="CASCADE"))
    entry_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("rider_ledger_entries.id", ondelete="CASCADE"))
    released_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


# --- R4 -------------------------------------------------------------------------


class R4Event(Base):
    """Cada aviso de R4 tal como llegó. Se guarda primero y se procesa después."""

    __tablename__ = "r4_events"

    id: Mapped[uuid.UUID] = _uuid_pk()
    tenant_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("tenants.id", ondelete="SET NULL"), index=True
    )
    # consulta | notifica | simf
    kind: Mapped[str] = mapped_column(String(20))
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB)
    signature_valid: Mapped[bool] = mapped_column(Boolean)
    # Evita procesar dos veces el mismo aviso.
    idempotency_key: Mapped[str] = mapped_column(String(120), unique=True)
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    processed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    error: Mapped[str | None] = mapped_column(Text)


class R4Credentials(TenantScoped, Timestamps, Base):
    __tablename__ = "r4_credentials"
    __table_args__ = (UniqueConstraint("tenant_id"),)

    id: Mapped[uuid.UUID] = _uuid_pk()
    # simulator | sandbox | production
    environment: Mapped[str] = mapped_column(String(20), default="simulator")
    commerce_token_enc: Mapped[str] = mapped_column(Text)
    uuid_token_enc: Mapped[str] = mapped_column(Text)
    # Hash del token UUID para identificar el comercio de un aviso sin descifrar.
    uuid_token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    commerce_phone: Mapped[str] = mapped_column(String(20))
    commerce_rif: Mapped[str | None] = mapped_column(String(20))
    # Cuenta desde la que esta tienda paga a sus motorizados. Sin ella no puede pagar por R4.
    payout_origin_account_enc: Mapped[str | None] = mapped_column(Text)
    last_event_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
