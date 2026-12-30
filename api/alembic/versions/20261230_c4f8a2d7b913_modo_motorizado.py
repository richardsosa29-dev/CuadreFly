"""modo motorizado: asignación, etapa de la entrega, código PIN y efectivo del cliente

Revision ID: c4f8a2d7b913
Revises: a7d3e9b1c604
Create Date: 2026-12-30 17:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = 'c4f8a2d7b913'
down_revision: str | None = 'a7d3e9b1c604'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column('tenants', sa.Column('delivery_pin_enabled', sa.Boolean(), server_default='false', nullable=False))
    op.add_column('orders', sa.Column('rider_user_id', sa.UUID(), nullable=True))
    op.add_column('orders', sa.Column('rider_link_version', sa.SmallInteger(), server_default='0', nullable=False))
    op.add_column('orders', sa.Column('delivery_stage', sa.String(12), nullable=True))
    op.add_column('orders', sa.Column('delivery_pin', sa.String(4), nullable=True))
    op.add_column('orders', sa.Column('delivery_note', sa.String(300), nullable=True))
    op.add_column('orders', sa.Column('cash_tendered_cents', sa.Integer(), nullable=True))
    op.create_foreign_key('fk_orders_rider_user_id', 'orders', 'users', ['rider_user_id'], ['id'], ondelete='SET NULL')
    op.create_index('ix_orders_rider', 'orders', ['rider_user_id', 'status'])


def downgrade() -> None:
    op.drop_index('ix_orders_rider', table_name='orders')
    op.drop_constraint('fk_orders_rider_user_id', 'orders', type_='foreignkey')
    for name in ('cash_tendered_cents', 'delivery_note', 'delivery_pin', 'delivery_stage', 'rider_link_version', 'rider_user_id'):
        op.drop_column('orders', name)
    op.drop_column('tenants', 'delivery_pin_enabled')
