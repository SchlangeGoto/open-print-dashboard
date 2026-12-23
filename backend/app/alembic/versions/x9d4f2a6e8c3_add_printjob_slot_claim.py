"""add printjob slot claim

Revision ID: x9d4f2a6e8c3
Revises: w8d4f2a6e9b1

Track each mapped AMS slot once per print job so a recorded slot is never
deducted twice and a never-recorded slot is closed as a gap instead of
charging a roll loaded later.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlmodel import UTCDateTime

revision: str = "x9d4f2a6e8c3"
down_revision: str | Sequence[str] | None = "w8d4f2a6e9b1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "printjob_slot_claim",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("print_job_id", sa.Uuid(), nullable=False),
        sa.Column("ams_id", sa.Integer(), nullable=False),
        sa.Column("slot_id", sa.Integer(), nullable=False),
        sa.Column("spool_id", sa.Uuid(), nullable=True),
        sa.Column("weight_g", sa.Float(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("claimed_at", UTCDateTime(), nullable=False),
        sa.ForeignKeyConstraint(["print_job_id"], ["printjob.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["spool_id"], ["spool.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "print_job_id",
            "ams_id",
            "slot_id",
            name="uq_printjob_slot_claim",
        ),
    )
    op.create_index(
        "ix_printjob_slot_claim_print_job_id",
        "printjob_slot_claim",
        ["print_job_id"],
    )


def downgrade() -> None:
    op.drop_index(
        "ix_printjob_slot_claim_print_job_id",
        table_name="printjob_slot_claim",
    )
    op.drop_table("printjob_slot_claim")
