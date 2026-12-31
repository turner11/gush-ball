from typing import Annotated

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.deps import DbSession, RequireAnyAdmin, RequireClubManager
from app.models import League, ManualLeague, StandingRow, Team, current_season
from app.routers.teams import ClubName

router = APIRouter(prefix="/manual-leagues", tags=["manual-leagues"])

Season = Annotated[int, Field(ge=2000, le=2100)]  # a start year; bounded so a typo is a 422, not a DB overflow


class ManualLeagueOut(BaseModel):
    model_config = {"from_attributes": True}

    id: int
    name: str
    season: int


class ManualLeaguesOut(BaseModel):
    current_season: int | None
    leagues: list[ManualLeagueOut]


class ManualLeagueCreate(BaseModel):
    name: ClubName
    season: Season | None = None


class ManualLeagueUpdate(BaseModel):
    name: ClubName = None  # omitted = unchanged; null -> 422 (NOT NULL column)
    season: Season = None


def _get_or_404(db: Session, league_id: int) -> ManualLeague:
    league = db.get(ManualLeague, league_id)
    if league is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Manual league {league_id} not found")
    return league


def _check_name_free(db: Session, name: str) -> None:
    # ponytail: ibasketball may add this name later; until one is renamed they share one standings table.
    # A same-instant duplicate create hits the unique index as a 500; catch IntegrityError if it ever matters.
    if db.scalar(select(League.id).where(League.name == name)) or db.scalar(select(ManualLeague.id).where(ManualLeague.name == name)):
        raise HTTPException(status.HTTP_409_CONFLICT, f"כבר קיימת ליגה בשם {name!r}")


@router.get("", response_model=ManualLeaguesOut)
def list_manual_leagues(_admin: RequireAnyAdmin, db: DbSession) -> ManualLeaguesOut:
    rows = db.scalars(select(ManualLeague).order_by(ManualLeague.season.desc(), ManualLeague.name))
    return ManualLeaguesOut(current_season=current_season(db), leagues=list(rows))


@router.post("", status_code=status.HTTP_201_CREATED, response_model=ManualLeagueOut)
def create_manual_league(payload: ManualLeagueCreate, _admin: RequireClubManager, db: DbSession) -> ManualLeague:
    season = payload.season or current_season(db)
    if season is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "season is required: no ibasketball leagues are loaded")
    _check_name_free(db, payload.name)
    if db.scalar(select(StandingRow.id).where(StandingRow.league_name == payload.name, StandingRow.source_url.is_not(None)).limit(1)):
        raise HTTPException(status.HTTP_409_CONFLICT, f"כבר קיימת טבלה בשם {payload.name!r}")  # an old scraped table is not ours to adopt
    league = ManualLeague(name=payload.name, season=season)
    db.add(league)
    db.commit()
    return league


@router.patch("/{league_id}", response_model=ManualLeagueOut)
def update_manual_league(league_id: int, payload: ManualLeagueUpdate, _admin: RequireClubManager, db: DbSession) -> ManualLeague:
    league = _get_or_404(db, league_id)
    updates = payload.model_dump(exclude_unset=True)
    new_name = updates.get("name")
    if new_name is not None and new_name != league.name:
        _check_name_free(db, new_name)
        if db.scalar(select(StandingRow.id).where(StandingRow.league_name == new_name).limit(1)):
            raise HTTPException(status.HTTP_409_CONFLICT, f"כבר קיימת טבלה בשם {new_name!r}")
        # standings join the league by name, so they move with it
        db.execute(update(StandingRow).where(StandingRow.league_name == league.name).values(league_name=new_name))
    for field, value in updates.items():
        setattr(league, field, value)
    db.commit()
    return league


@router.delete("/{league_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_manual_league(league_id: int, _admin: RequireClubManager, db: DbSession) -> None:
    league = _get_or_404(db, league_id)
    teams = list(db.scalars(select(Team.name).where(Team.manual_league_id == league_id).order_by(Team.name)))
    if teams:
        raise HTTPException(status.HTTP_409_CONFLICT, f"הליגה משויכת לקבוצות: {', '.join(teams)}")
    db.delete(league)  # standings rows are kept
    db.commit()
