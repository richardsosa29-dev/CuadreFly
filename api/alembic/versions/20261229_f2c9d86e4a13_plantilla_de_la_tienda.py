"""plantilla de la tienda

Revision ID: f2c9d86e4a13
Revises: e1b7c45d9f02
Create Date: 2026-12-29 16:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = 'f2c9d86e4a13'
down_revision: str | None = 'e1b7c45d9f02'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column('tenants', sa.Column('template', sa.String(length=20), server_default='carta', nullable=False))


def downgrade() -> None:
    op.drop_column('tenants', 'template')
