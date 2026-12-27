"""add player briefing_seen_clip_ids

Revision ID: e41c71522333
Revises: 34ee8dd60224
Create Date: 2026-12-27 07:02:34.112448

"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'e41c71522333'
down_revision: str | Sequence[str] | None = '34ee8dd60224'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("players", sa.Column("briefing_seen_clip_ids", sa.JSON(), nullable=False, server_default="[]"))


def downgrade() -> None:
    op.drop_column("players", "briefing_seen_clip_ids")
