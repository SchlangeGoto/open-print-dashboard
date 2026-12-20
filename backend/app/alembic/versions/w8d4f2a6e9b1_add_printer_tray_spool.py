"""add printer tray spool association

Revision ID: w8d4f2a6e9b1
Revises: v7c3e1f9b2d5

Track which tray slot each loaded spool occupies so multiple untagged rolls
can be seated in one printer without overloading ``spool.printer_id``.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlmodel import UTCDateTime

revision: str = "w8d4f2a6e9b1"
down_revision: str | Sequence[str] | None = "v7c3e1f9b2d5"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "printer_tray_spool",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("printer_id", sa.Uuid(), nullable=False),
        sa.Column("ams_id", sa.Integer(), nullable=False),
        sa.Column("tray_id", sa.Integer(), nullable=False),
        sa.Column("spool_id", sa.Uuid(), nullable=False),
        sa.Column("loaded_at", UTCDateTime(), nullable=False),
        sa.Column("updated_at", UTCDateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["printer_id"], ["printer.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(["spool_id"], ["spool.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "printer_id", "ams_id", "tray_id", name="uq_printer_tray_slot"
        ),
        sa.UniqueConstraint("spool_id", name="uq_printer_tray_spool"),
    )
    op.create_index(
        "ix_printer_tray_spool_printer_id",
        "printer_tray_spool",
        ["printer_id"],
    )

    # Every spool currently loaded in a printer gets one tray slot. The active
    # spool (or the oldest one) is treated as the external slot; any unexpected
    # extra rows sharing a printer get distinct AMS 0 trays so the unique
    # constraint cannot fail during the backfill.
    op.execute(
        sa.text(
            """
            WITH ranked AS (
                SELECT
                    id,
                    printer_id,
                    ROW_NUMBER() OVER (
                        PARTITION BY printer_id
                        ORDER BY active DESC, created_at ASC NULLS LAST, id
                    ) AS rn
                FROM spool
                WHERE printer_id IS NOT NULL
            )
            INSERT INTO printer_tray_spool (
                id, printer_id, ams_id, tray_id, spool_id, loaded_at, updated_at
            )
            SELECT
                gen_random_uuid(),
                printer_id,
                CASE WHEN rn = 1 THEN -1 ELSE (rn - 2) / 4 END,
                CASE WHEN rn = 1 THEN 0 ELSE (rn - 2) % 4 END,
                id,
                now(),
                now()
            FROM ranked
            """
        )
    )


def downgrade() -> None:
    op.drop_index(
        "ix_printer_tray_spool_printer_id", table_name="printer_tray_spool"
    )
    op.drop_table("printer_tray_spool")
