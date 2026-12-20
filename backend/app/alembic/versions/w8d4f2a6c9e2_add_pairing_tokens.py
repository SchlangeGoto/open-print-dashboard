"""add mobile QR pairing tokens and audit log

Revision ID: w8d4f2a6c9e2
Revises: x9d4f2a6e8c3
"""

from collections.abc import Sequence

import sqlalchemy as sa
import sqlmodel.sql.sqltypes
from alembic import op
from sqlmodel import UTCDateTime

revision: str = "w8d4f2a6c9e2"
down_revision: str | Sequence[str] | None = "x9d4f2a6e8c3"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "pairing_token",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column(
            "token_hash",
            sqlmodel.sql.sqltypes.AutoString(length=64),
            nullable=False,
        ),
        sa.Column("created_at", UTCDateTime(), nullable=False),
        sa.Column("expires_at", UTCDateTime(), nullable=False),
        sa.Column("consumed_at", UTCDateTime(), nullable=True),
        sa.Column("revoked_at", UTCDateTime(), nullable=True),
        sa.Column(
            "created_by_ip",
            sqlmodel.sql.sqltypes.AutoString(length=64),
            nullable=True,
        ),
        sa.Column(
            "created_by_user_agent",
            sqlmodel.sql.sqltypes.AutoString(length=255),
            nullable=True,
        ),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        op.f("ix_pairing_token_user_id"),
        "pairing_token",
        ["user_id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_pairing_token_token_hash"),
        "pairing_token",
        ["token_hash"],
        unique=True,
    )

    op.create_table(
        "pairing_audit_log",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column(
            "event",
            sqlmodel.sql.sqltypes.AutoString(length=32),
            nullable=False,
        ),
        sa.Column("actor_user_id", sa.Uuid(), nullable=True),
        sa.Column("token_id", sa.Uuid(), nullable=True),
        sa.Column(
            "reason",
            sqlmodel.sql.sqltypes.AutoString(length=64),
            nullable=True,
        ),
        sa.Column(
            "ip_address",
            sqlmodel.sql.sqltypes.AutoString(length=64),
            nullable=True,
        ),
        sa.Column(
            "user_agent",
            sqlmodel.sql.sqltypes.AutoString(length=255),
            nullable=True,
        ),
        sa.Column("created_at", UTCDateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["actor_user_id"], ["user.id"], ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        op.f("ix_pairing_audit_log_event"),
        "pairing_audit_log",
        ["event"],
        unique=False,
    )
    op.create_index(
        op.f("ix_pairing_audit_log_actor_user_id"),
        "pairing_audit_log",
        ["actor_user_id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_pairing_audit_log_token_id"),
        "pairing_audit_log",
        ["token_id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_pairing_audit_log_created_at"),
        "pairing_audit_log",
        ["created_at"],
        unique=False,
    )
    op.create_index(
        "uq_pairing_audit_expire_token",
        "pairing_audit_log",
        ["token_id"],
        unique=True,
        postgresql_where=sa.text(
            "event = 'pairing.expire' AND token_id IS NOT NULL"
        ),
    )


def downgrade() -> None:
    op.drop_index(
        "uq_pairing_audit_expire_token",
        table_name="pairing_audit_log",
    )
    op.drop_index(
        op.f("ix_pairing_audit_log_created_at"),
        table_name="pairing_audit_log",
    )
    op.drop_index(
        op.f("ix_pairing_audit_log_token_id"),
        table_name="pairing_audit_log",
    )
    op.drop_index(
        op.f("ix_pairing_audit_log_actor_user_id"),
        table_name="pairing_audit_log",
    )
    op.drop_index(
        op.f("ix_pairing_audit_log_event"),
        table_name="pairing_audit_log",
    )
    op.drop_table("pairing_audit_log")

    op.drop_index(
        op.f("ix_pairing_token_token_hash"),
        table_name="pairing_token",
    )
    op.drop_index(
        op.f("ix_pairing_token_user_id"),
        table_name="pairing_token",
    )
    op.drop_table("pairing_token")
