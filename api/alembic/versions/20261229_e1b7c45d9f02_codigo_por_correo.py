"""código de verificación por correo

Revision ID: e1b7c45d9f02
Revises: d8a3f60b2c17
Create Date: 2026-12-29 10:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = 'e1b7c45d9f02'
down_revision: str | None = 'd8a3f60b2c17'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        'users', sa.Column('email_code_enabled', sa.Boolean(), server_default=sa.text('false'), nullable=False)
    )


def downgrade() -> None:
    op.drop_column('users', 'email_code_enabled')
