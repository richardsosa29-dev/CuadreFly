"""la cuenta de origen sobra: R4 la deduce del token Commerce de cada tienda (guía R4 Conecta v3.1)

Revision ID: f3c9b7e2a816
Revises: e8a4d6f1b205
Create Date: 2026-12-31 09:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = 'f3c9b7e2a816'
down_revision: str | None = 'e8a4d6f1b205'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Nunca llegó a usarse: no había forma de cargarla.
    op.drop_column('r4_credentials', 'payout_origin_account_enc')


def downgrade() -> None:
    op.add_column('r4_credentials', sa.Column('payout_origin_account_enc', sa.Text(), nullable=True))
