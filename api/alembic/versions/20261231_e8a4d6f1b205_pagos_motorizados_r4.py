"""pagos a motorizados por R4: lotes, pagos y asientos que cubre cada uno

Revision ID: e8a4d6f1b205
Revises: d5b1c8e3f704
Create Date: 2026-12-30 20:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql


revision: str = 'e8a4d6f1b205'
down_revision: str | None = 'd5b1c8e3f704'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column('r4_credentials', sa.Column('payout_origin_account_enc', sa.Text(), nullable=True))

    op.create_table(
        'rider_payout_batches',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('status', sa.String(12), nullable=False),
        sa.Column('exchange_rate_bcv', sa.Numeric(14, 4), nullable=True),
        sa.Column('rate_day', sa.Date(), nullable=True),
        sa.Column('request_id', sa.UUID(), nullable=False),
        sa.Column('created_by', sa.UUID(), nullable=True),
        sa.Column('approved_by', sa.UUID(), nullable=True),
        sa.Column('approved_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('tenant_id', sa.UUID(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(['created_by'], ['users.id'], ondelete='SET NULL'),
        sa.ForeignKeyConstraint(['approved_by'], ['users.id'], ondelete='SET NULL'),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('tenant_id', 'request_id'),
    )
    op.create_index('ix_rider_payout_batches_tenant_id', 'rider_payout_batches', ['tenant_id'])

    op.create_table(
        'rider_payouts',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('batch_id', sa.UUID(), nullable=False),
        sa.Column('rider_id', sa.UUID(), nullable=False),
        sa.Column('status', sa.String(12), nullable=False),
        sa.Column('amount_usd_cents', sa.BigInteger(), nullable=False),
        sa.Column('amount_ves_cents', sa.BigInteger(), nullable=True),
        sa.Column('destination_enc', sa.Text(), nullable=False),
        sa.Column('idempotency_key', sa.String(40), nullable=True),
        sa.Column('r4_operation_id', sa.String(60), nullable=True),
        sa.Column('r4_reference', sa.String(40), nullable=True),
        sa.Column('bank_response_code', sa.String(20), nullable=True),
        sa.Column('bank_message', sa.String(300), nullable=True),
        sa.Column('raw_response', postgresql.JSONB(), nullable=True),
        sa.Column('review_note', sa.String(300), nullable=True),
        sa.Column('sent_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('closed_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('tenant_id', sa.UUID(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(['batch_id'], ['rider_payout_batches.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['rider_id'], ['riders.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('batch_id', 'rider_id'),
        sa.UniqueConstraint('idempotency_key'),
        sa.CheckConstraint('amount_usd_cents > 0', name='ck_rider_payouts_positive'),
    )
    op.create_index('ix_rider_payouts_tenant_id', 'rider_payouts', ['tenant_id'])
    op.create_index('ix_rider_payouts_rider', 'rider_payouts', ['rider_id', 'created_at'])

    op.create_table(
        'rider_payout_entries',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('payout_id', sa.UUID(), nullable=False),
        sa.Column('entry_id', sa.UUID(), nullable=False),
        sa.Column('released_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('tenant_id', sa.UUID(), nullable=False),
        sa.ForeignKeyConstraint(['payout_id'], ['rider_payouts.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['entry_id'], ['rider_ledger_entries.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_rider_payout_entries_tenant_id', 'rider_payout_entries', ['tenant_id'])
    op.create_index('ix_rider_payout_entries_payout', 'rider_payout_entries', ['payout_id'])
    # Un asiento está en un solo pago vivo; al rechazarse el pago queda libre para el siguiente.
    op.create_index(
        'uq_rider_payout_entries_live', 'rider_payout_entries', ['entry_id'],
        unique=True, postgresql_where=sa.text('released_at IS NULL'),
    )

    op.add_column('rider_ledger_entries', sa.Column('payout_id', sa.UUID(), nullable=True))
    op.create_foreign_key(
        'fk_rider_ledger_payout_id', 'rider_ledger_entries', 'rider_payouts', ['payout_id'], ['id'], ondelete='CASCADE'
    )
    # Cada pago se descuenta una vez y, si falla, se devuelve una vez.
    op.create_index(
        'uq_rider_ledger_payout_kind', 'rider_ledger_entries', ['payout_id', 'kind'],
        unique=True, postgresql_where=sa.text("kind IN ('payout', 'payout_reversal')"),
    )


def downgrade() -> None:
    op.drop_index('uq_rider_ledger_payout_kind', table_name='rider_ledger_entries')
    op.drop_constraint('fk_rider_ledger_payout_id', 'rider_ledger_entries', type_='foreignkey')
    op.drop_column('rider_ledger_entries', 'payout_id')
    op.drop_table('rider_payout_entries')
    op.drop_table('rider_payouts')
    op.drop_table('rider_payout_batches')
    op.drop_column('r4_credentials', 'payout_origin_account_enc')
