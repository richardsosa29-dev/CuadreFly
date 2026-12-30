"""delivery por GPS: tarifa por ruta, polígonos, H3 y posición del motorizado

Revision ID: a7d3e9b1c604
Revises: f2c9d86e4a13
Create Date: 2026-12-30 11:30:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql


revision: str = 'a7d3e9b1c604'
down_revision: str | None = 'f2c9d86e4a13'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Todas admiten vacío: los pedidos anteriores, los de pick-up y los de zona no las usan.
ORDER_COLUMNS = [
    ('pickup_lat', sa.Float()),
    ('pickup_lng', sa.Float()),
    ('dropoff_lat', sa.Float()),
    ('dropoff_lng', sa.Float()),
    ('route_polyline', postgresql.JSONB()),
    ('distance_km', sa.Numeric(6, 2)),
    ('duration_min', sa.SmallInteger()),
    ('h3_origin', sa.String(16)),
    ('h3_dest', sa.String(16)),
    ('pricing_breakdown_json', postgresql.JSONB()),
    ('driver_lat', sa.Float()),
    ('driver_lng', sa.Float()),
    ('driver_heading', sa.Float()),
    ('driver_updated_at', sa.DateTime(timezone=True)),
]


def upgrade() -> None:
    op.create_table(
        'delivery_pricing',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('mode', sa.String(10), nullable=False),
        sa.Column('store_lat', sa.Float()),
        sa.Column('store_lng', sa.Float()),
        sa.Column('store_h3', sa.String(16)),
        sa.Column('base_fee_usd_cents', sa.Integer(), nullable=False),
        sa.Column('min_fee_usd_cents', sa.Integer(), nullable=False),
        sa.Column('included_km', sa.Numeric(5, 2), nullable=False),
        sa.Column('cost_per_km_usd_cents', sa.Integer(), nullable=False),
        sa.Column('cost_per_min_usd_cents', sa.Integer(), nullable=False),
        sa.Column('max_delivery_radius_km', sa.Numeric(5, 2), nullable=False),
        sa.Column('commercial_subsidy_usd_cents', sa.Integer(), nullable=False),
        sa.Column('rain_active', sa.Boolean(), nullable=False),
        sa.Column('rain_surcharge_pct', sa.SmallInteger(), nullable=False),
        sa.Column('night_surcharge_pct', sa.SmallInteger(), nullable=False),
        sa.Column('night_from', sa.Time(), nullable=False),
        sa.Column('night_to', sa.Time(), nullable=False),
        sa.Column('surge_enabled', sa.Boolean(), nullable=False),
        sa.Column('surge_from_orders', sa.SmallInteger(), nullable=False),
        sa.Column('surge_max_pct', sa.SmallInteger(), nullable=False),
        sa.Column('delivery_zones_geojson', postgresql.JSONB(), nullable=False),
        sa.Column('tenant_id', sa.UUID(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('tenant_id'),
    )
    op.create_index('ix_delivery_pricing_tenant_id', 'delivery_pricing', ['tenant_id'])
    for name, kind in ORDER_COLUMNS:
        op.add_column('orders', sa.Column(name, kind, nullable=True))
    op.create_index('ix_orders_h3_dest', 'orders', ['tenant_id', 'h3_dest', 'created_at'])


def downgrade() -> None:
    op.drop_index('ix_orders_h3_dest', table_name='orders')
    for name, _ in reversed(ORDER_COLUMNS):
        op.drop_column('orders', name)
    op.drop_table('delivery_pricing')
