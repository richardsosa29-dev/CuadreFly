"""dominio propio de cada tienda

Revision ID: b4d1e8c3a7f2
Revises: 7c1d4e2a9b10
Create Date: 2026-12-09 10:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = 'b4d1e8c3a7f2'
down_revision: str | None = '7c1d4e2a9b10'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column('tenants', sa.Column('custom_domain', sa.String(length=253), nullable=True))
    op.add_column('tenants', sa.Column('domain_status', sa.String(length=20), nullable=True))
    op.add_column('tenants', sa.Column('domain_note', sa.String(length=200), nullable=True))
    op.add_column('tenants', sa.Column('domain_dns_ok', sa.Boolean(), nullable=True))
    op.add_column('tenants', sa.Column('domain_checked_at', sa.DateTime(timezone=True), nullable=True))
    op.add_column('tenants', sa.Column('domain_approved_at', sa.DateTime(timezone=True), nullable=True))
    op.create_unique_constraint('uq_tenants_custom_domain', 'tenants', ['custom_domain'])


def downgrade() -> None:
    op.drop_constraint('uq_tenants_custom_domain', 'tenants', type_='unique')
    op.drop_column('tenants', 'domain_approved_at')
    op.drop_column('tenants', 'domain_checked_at')
    op.drop_column('tenants', 'domain_dns_ok')
    op.drop_column('tenants', 'domain_note')
    op.drop_column('tenants', 'domain_status')
    op.drop_column('tenants', 'custom_domain')
