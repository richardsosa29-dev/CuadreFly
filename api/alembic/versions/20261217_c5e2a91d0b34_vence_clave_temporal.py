"""la contraseña temporal vence

Revision ID: c5e2a91d0b34
Revises: b4d1e8c3a7f2
Create Date: 2026-12-17 12:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = 'c5e2a91d0b34'
down_revision: str | None = 'b4d1e8c3a7f2'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column('users', sa.Column('temp_password_expires_at', sa.DateTime(timezone=True), nullable=True))
    # Las temporales que ya existían vencen en 72 horas desde ahora.
    op.execute(
        "UPDATE users SET temp_password_expires_at = now() + interval '72 hours' WHERE must_change_password"
    )


def downgrade() -> None:
    op.drop_column('users', 'temp_password_expires_at')
