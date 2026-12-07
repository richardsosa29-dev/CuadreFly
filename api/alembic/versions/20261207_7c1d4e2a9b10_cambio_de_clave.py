"""cambio de clave obligatorio

Revision ID: 7c1d4e2a9b10
Revises: 2e2f928f5e65
Create Date: 2026-12-07 20:10:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = '7c1d4e2a9b10'
down_revision: str | None = '2e2f928f5e65'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        'users',
        sa.Column('must_change_password', sa.Boolean(), server_default=sa.text('false'), nullable=False),
    )


def downgrade() -> None:
    op.drop_column('users', 'must_change_password')
