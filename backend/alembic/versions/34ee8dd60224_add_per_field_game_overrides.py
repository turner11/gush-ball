"""add per-field game overrides

Revision ID: 34ee8dd60224
Revises: c7da18596389
Create Date: 2026-12-02 12:12:13.451184

"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = '34ee8dd60224'
down_revision: str | Sequence[str] | None = 'c7da18596389'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column('games', sa.Column('scheduled_at_overridden', sa.Boolean(), server_default=sa.false(), nullable=False))
    op.add_column('games', sa.Column('score_overridden', sa.Boolean(), server_default=sa.false(), nullable=False))
    # old overrides keep their date protected; a result is protected only if one exists or the admin rejected it
    op.execute(
        "UPDATE games SET scheduled_at_overridden = is_manually_overridden, "
        "score_overridden = is_manually_overridden AND (status <> 'SCHEDULED' OR team_score IS NOT NULL "
        "OR opponent_score IS NOT NULL OR scrape_suggestion_dismissed)"
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column('games', 'score_overridden')
    op.drop_column('games', 'scheduled_at_overridden')
