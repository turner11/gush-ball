"""add manual leagues

Revision ID: 363ff18b7438
Revises: e41c71522333
Create Date: 2026-12-29 23:23:42.523231

"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = '363ff18b7438'
down_revision: str | Sequence[str] | None = 'e41c71522333'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "manual_leagues",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("season", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("name", name="uq_manual_leagues_name"),
    )
    op.add_column("teams", sa.Column("manual_league_id", sa.Integer(), nullable=True))
    op.create_foreign_key("fk_teams_manual_league_id_manual_leagues", "teams", "manual_leagues", ["manual_league_id"], ["id"])
    op.create_check_constraint(
        "ck_teams_manual_league_unlinked",
        "teams",
        "manual_league_id IS NULL OR (ibasketball_team_url IS NULL AND ibasketball_league_url IS NULL)",
    )


def downgrade() -> None:
    op.drop_constraint("ck_teams_manual_league_unlinked", "teams", type_="check")
    op.drop_constraint("fk_teams_manual_league_id_manual_leagues", "teams", type_="foreignkey")
    op.drop_column("teams", "manual_league_id")
    op.drop_table("manual_leagues")
