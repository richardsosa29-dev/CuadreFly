"""solicitudes de contacto de la página de venta

Revision ID: d8a3f60b2c17
Revises: c5e2a91d0b34
Create Date: 2026-12-18 09:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = 'd8a3f60b2c17'
down_revision: str | None = 'c5e2a91d0b34'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        'contact_requests',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('name', sa.String(length=120), nullable=False),
        sa.Column('business', sa.String(length=120), nullable=False),
        sa.Column('city', sa.String(length=80), nullable=True),
        sa.Column('phone', sa.String(length=20), nullable=False),
        sa.Column('email', sa.String(length=254), nullable=True),
        sa.Column('message', sa.String(length=1000), nullable=True),
        sa.Column('status', sa.String(length=20), server_default='new', nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.PrimaryKeyConstraint('id', name=op.f('pk_contact_requests')),
    )
    op.create_index(op.f('ix_contact_requests_created_at'), 'contact_requests', ['created_at'])


def downgrade() -> None:
    op.drop_index(op.f('ix_contact_requests_created_at'), table_name='contact_requests')
    op.drop_table('contact_requests')
