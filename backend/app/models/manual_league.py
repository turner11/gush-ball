from datetime import UTC, datetime

from sqlalchemy import DateTime, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


class ManualLeague(Base):
    """A league for teams that are not on ibasketball, made by hand. It is not a `League` row because
    `sync_leagues` deletes every `League` the API stops returning. Standings rows join it by `name`."""

    __tablename__ = "manual_leagues"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120), unique=True)
    season: Mapped[int]  # start year: 2026 for "2026-27"
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(UTC))
