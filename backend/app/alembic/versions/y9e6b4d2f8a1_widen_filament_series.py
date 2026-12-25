"""widen filament.series for Open Filament Database names

Revision ID: y9e6b4d2f8a1
Revises: w8d4f2a6c9e2

Open Filament Database product-line names can exceed the old 50-character
limit, so give series the same 100-character budget as other catalog text.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "y9e6b4d2f8a1"
down_revision: str | Sequence[str] | None = "w8d4f2a6c9e2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.alter_column(
        "filament",
        "series",
        existing_type=sa.String(length=50),
        type_=sa.String(length=100),
        existing_nullable=True,
    )


def downgrade() -> None:
    op.alter_column(
        "filament",
        "series",
        existing_type=sa.String(length=100),
        type_=sa.String(length=50),
        existing_nullable=True,
    )
