"""liquidación de motorizados: ficha, tarifa real, comisión y libro de asientos

Revision ID: d5b1c8e3f704
Revises: c4f8a2d7b913
Create Date: 2026-12-30 18:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = 'd5b1c8e3f704'
down_revision: str | None = 'c4f8a2d7b913'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column('tenants', sa.Column('rider_commission_kind', sa.String(10), server_default='none', nullable=False))
    op.add_column('tenants', sa.Column('rider_commission_value', sa.Integer(), server_default='0', nullable=False))

    op.create_table(
        'riders',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('user_id', sa.UUID(), nullable=True),
        sa.Column('name', sa.String(120), nullable=False),
        sa.Column('is_active', sa.Boolean(), server_default='true', nullable=False),
        sa.Column('payout_data_enc', sa.Text(), nullable=True),
        sa.Column('payout_data_changed_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('payout_enabled', sa.Boolean(), server_default='false', nullable=False),
        sa.Column('commission_kind', sa.String(10), nullable=True),
        sa.Column('commission_value', sa.Integer(), server_default='0', nullable=False),
        sa.Column('tenant_id', sa.UUID(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='SET NULL'),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('tenant_id', 'user_id'),
    )
    op.create_index('ix_riders_tenant_id', 'riders', ['tenant_id'])
    # Quien ya es motorizado de una tienda estrena su ficha.
    op.execute(
        "INSERT INTO riders (id, tenant_id, user_id, name) "
        "SELECT gen_random_uuid(), m.tenant_id, m.user_id, u.full_name "
        "FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.role = 'rider'"
    )

    op.add_column('orders', sa.Column('rider_id', sa.UUID(), nullable=True))
    op.add_column('orders', sa.Column('delivered_at', sa.DateTime(timezone=True), nullable=True))
    op.add_column('orders', sa.Column('rider_gross_fee_usd_cents', sa.Integer(), nullable=True))
    op.add_column('orders', sa.Column('rider_commission_usd_cents', sa.Integer(), nullable=True))
    op.add_column('orders', sa.Column('rider_tip_usd_cents', sa.Integer(), server_default='0', nullable=False))
    op.add_column('orders', sa.Column('rider_net_earning_usd_cents', sa.Integer(), nullable=True))
    op.create_foreign_key('fk_orders_rider_id', 'orders', 'riders', ['rider_id'], ['id'], ondelete='SET NULL')
    op.create_index('ix_orders_delivered', 'orders', ['tenant_id', 'delivered_at'])
    # Las entregas que están en la calle pasan a la ficha de quien las lleva.
    op.execute(
        "UPDATE orders o SET rider_id = r.id FROM riders r "
        "WHERE r.tenant_id = o.tenant_id AND r.user_id = o.rider_user_id AND o.status NOT IN ('delivered', 'cancelled')"
    )

    op.create_table(
        'rider_ledger_entries',
        sa.Column('id', sa.UUID(), nullable=False),
        sa.Column('rider_id', sa.UUID(), nullable=False),
        sa.Column('order_id', sa.UUID(), nullable=True),
        sa.Column('kind', sa.String(20), nullable=False),
        sa.Column('amount_usd_cents', sa.BigInteger(), nullable=False),
        sa.Column('cash_currency', sa.String(3), nullable=True),
        sa.Column('cash_cents', sa.BigInteger(), server_default='0', nullable=False),
        sa.Column('cash_value_usd_cents', sa.BigInteger(), server_default='0', nullable=False),
        sa.Column('category', sa.String(20), nullable=True),
        sa.Column('reason', sa.String(300), nullable=True),
        sa.Column('created_by', sa.UUID(), nullable=True),
        sa.Column('request_id', sa.UUID(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('tenant_id', sa.UUID(), nullable=False),
        sa.ForeignKeyConstraint(['rider_id'], ['riders.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['order_id'], ['orders.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['created_by'], ['users.id'], ondelete='SET NULL'),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('tenant_id', 'request_id'),
        sa.CheckConstraint("(cash_currency IS NULL) = (cash_cents = 0)", name='ck_rider_ledger_cash'),
    )
    op.create_index('ix_rider_ledger_entries_tenant_id', 'rider_ledger_entries', ['tenant_id'])
    op.create_index('ix_rider_ledger_rider', 'rider_ledger_entries', ['rider_id', 'created_at'])
    op.create_index(
        'uq_rider_ledger_order_kind', 'rider_ledger_entries', ['order_id', 'kind'],
        unique=True, postgresql_where=sa.text('order_id IS NOT NULL'),
    )
    # Un asiento no se corrige: se compensa con otro. Solo pasan los cambios que arrastra una llave
    # foránea (borrar la tienda completa, o un usuario), que llegan desde otro trigger.
    op.execute(
        """
        CREATE FUNCTION rider_ledger_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF pg_trigger_depth() > 1 THEN
                RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
            END IF;
            RAISE EXCEPTION 'rider_ledger_entries es inmutable: registra un asiento que lo compense';
        END $$
        """
    )
    op.execute(
        "CREATE TRIGGER rider_ledger_immutable BEFORE UPDATE OR DELETE ON rider_ledger_entries "
        "FOR EACH ROW EXECUTE FUNCTION rider_ledger_immutable()"
    )


def downgrade() -> None:
    op.drop_table('rider_ledger_entries')
    op.execute("DROP FUNCTION rider_ledger_immutable()")
    op.drop_index('ix_orders_delivered', table_name='orders')
    op.drop_constraint('fk_orders_rider_id', 'orders', type_='foreignkey')
    for name in (
        'rider_net_earning_usd_cents', 'rider_tip_usd_cents', 'rider_commission_usd_cents',
        'rider_gross_fee_usd_cents', 'delivered_at', 'rider_id',
    ):
        op.drop_column('orders', name)
    op.drop_table('riders')
    op.drop_column('tenants', 'rider_commission_value')
    op.drop_column('tenants', 'rider_commission_kind')
