import importlib.util
from pathlib import Path

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine, text

_path = next((Path(__file__).resolve().parents[1] / "alembic" / "versions").glob("34ee8dd60224_*.py"))
_spec = importlib.util.spec_from_file_location("game_overrides_migration", _path)
migration = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(migration)


def test_backfill_protects_existing_admin_results_only() -> None:
    engine = create_engine("sqlite://")
    with engine.begin() as conn:
        conn.execute(
            text(
                "CREATE TABLE games (id INTEGER PRIMARY KEY, status TEXT, team_score INT, opponent_score INT, "
                "is_manually_overridden BOOL, scrape_suggestion_dismissed BOOL)"
            )
        )
        conn.execute(
            text(
                "INSERT INTO games VALUES (1, 'SCHEDULED', NULL, NULL, 1, 0), (2, 'FINAL', 80, 70, 1, 0), "
                "(3, 'SCHEDULED', NULL, NULL, 1, 1), (4, 'FINAL', 80, 70, 0, 0)"
            )
        )
        with Operations.context(MigrationContext.configure(conn)):
            migration.upgrade()
        rows = conn.execute(text("SELECT id, scheduled_at_overridden, score_overridden FROM games ORDER BY id")).all()
    # (date, score) protected: no-score override only date; FINAL and dismissed also score; untouched row neither
    assert [(i, bool(d), bool(s)) for i, d, s in rows] == [(1, True, False), (2, True, True), (3, True, True), (4, False, False)]
