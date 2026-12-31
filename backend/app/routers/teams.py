import logging
import re
from typing import Annotated, Literal
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, BackgroundTasks, HTTPException, status
from pydantic import AfterValidator, AnyUrl, BaseModel, HttpUrl, StringConstraints, UrlConstraints
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app import scrape_club, scrape_games
from app.db import SessionLocal
from app.deps import (
    DbSession,
    RequireAdmin,
    RequireAnyAdmin,
    RequireTeamAdmin,
    admin_clubs,
    check_admin_grant,
    check_club_scope,
    check_team_scope,
    get_team_or_404,
)
from app.models import AdminUser, ManualLeague, Membership, Team, get_or_create_club
from app.security import Email, Username, hash_password

router = APIRouter(prefix="/teams", tags=["teams"])
log = logging.getLogger(__name__)

HexColor = Annotated[str, StringConstraints(pattern=r"^#[0-9a-fA-F]{6}$")]
# Match the backing DB column widths (see app/models/team.py) so an oversized
# value is a clean 422 instead of a raw DB error.
Name = Annotated[str, StringConstraints(max_length=120)]
ClubName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Address = Annotated[str, StringConstraints(max_length=300)]
About = Annotated[str, StringConstraints(strip_whitespace=True, max_length=5000)]
Url500 = Annotated[HttpUrl, UrlConstraints(max_length=500)]
# a bundled preset key in frontend/public/backgrounds, or an image URL (upload or external)
class TitledImage(BaseModel):
    """One image in an admin-edited JSON list (club about, game media); stored as-is."""

    url: Url500
    title: Name | None = None
    title_en: Name | None = None


Background = Literal["hoop-1", "hoop-2"] | Url500


def _require_ibasketball(url: HttpUrl) -> HttpUrl:
    # The scraper fetches these server-side, so pin them to the real source (SSRF).
    if scrape_games.ibasketball_url_or_none(str(url)) is None:
        raise ValueError("must be an https://ibasketball.co.il URL")
    return url


IbasketballUrl = Annotated[Url500, AfterValidator(_require_ibasketball)]

_WIKIPEDIA_HOST = re.compile(r"^[a-z-]+(\.m)?\.wikipedia\.org$")


def _require_wikipedia(url: HttpUrl) -> HttpUrl:
    # The visitor's browser fetches the summary from this host; pin it. netloc (not hostname)
    # rejects userinfo, ports and backslash tricks, as in scrape_games.ibasketball_url_or_none.
    if url.scheme != "https" or not _WIKIPEDIA_HOST.match(urlsplit(str(url)).netloc.lower()):
        raise ValueError("must be an https://<lang>.wikipedia.org URL")
    return url


WikipediaUrl = Annotated[Url500, AfterValidator(_require_wikipedia)]


class TeamUpdate(BaseModel):
    name: Name | None = None
    name_en: Name | None = None
    club: ClubName | None = None
    primary_color: HexColor | None = None
    secondary_color: HexColor | None = None
    logo_url: Url500 | None = None
    background: Background | None = None
    home_court_address: Address | None = None
    about: About | None = None
    about_en: About | None = None
    facebook_url: Url500 | None = None
    instagram_url: Url500 | None = None
    youtube_url: Url500 | None = None
    tiktok_url: Url500 | None = None
    twitter_url: Url500 | None = None
    wikipedia_url: WikipediaUrl | None = None
    ibasketball_team_url: IbasketballUrl | None = None
    ibasketball_league_url: IbasketballUrl | None = None
    manual_league_id: int | None = None


class TeamCreate(TeamUpdate):
    name: Name  # required on create, unlike every other field


class TeamOut(BaseModel):
    model_config = {"from_attributes": True}

    id: int
    name: str
    name_en: str | None
    club: str | None
    slug: str
    primary_color: str | None
    secondary_color: str | None
    logo_url: str | None
    background: str
    home_court_address: str | None
    about: str | None
    about_en: str | None
    facebook_url: str | None
    instagram_url: str | None
    youtube_url: str | None
    tiktok_url: str | None
    twitter_url: str | None
    wikipedia_url: str | None
    ibasketball_team_url: str | None
    ibasketball_league_url: str | None
    league_url_suggestion: str | None
    manual_league_id: int | None


class ClubPreviewIn(BaseModel):
    club_url: IbasketballUrl


class ClubTeamOut(BaseModel):
    name: str
    ibasketball_team_url: str
    ibasketball_league_url: str | None
    league_name: str | None
    home_court_address: str | None
    logo_url: str | None


class ClubPreviewStatusOut(BaseModel):
    running: bool
    rows: list[ClubTeamOut] | None = None
    error: Literal["unreachable", "not_a_club", "failed"] | None = None


class AdminCreate(BaseModel):
    username: Username
    password: Annotated[str, StringConstraints(min_length=8)]
    email: Email | None = None
    scope: Literal["team", "club"] = "team"


class AdminOut(BaseModel):
    id: int
    username: str
    display_name: str
    email: str | None
    club: str | None  # set for a club-scope grant


class AssignIn(BaseModel):
    scope: Literal["team", "club"] = "team"


class AssignableUserOut(BaseModel):
    id: int
    username: str
    display_name: str
    team_ids: list[int]  # teams they admin directly


def _slugify(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    return slug or "team"


def _unique_slug(db: Session, base: str) -> str:
    slug = base
    suffix = 1
    while db.scalar(select(Team).where(Team.slug == slug)) is not None:
        suffix += 1
        slug = f"{base}-{suffix}"
    return slug


def _stringify_urls(data: dict) -> dict:
    """Pydantic's AnyUrl doesn't map to SQLAlchemy's String column; store as plain str."""
    return {k: (str(v) if isinstance(v, AnyUrl) else v) for k, v in data.items()}


# Same pattern as routers/sync.py: the scrape sleeps (crawl delay), so it runs in a BackgroundTask,
# guarded by a module-level flag (safe because club_preview is `async def` on one uvicorn worker).
# ponytail: in-memory single result, lost on restart; one scan at a time across admins.
_preview_running = False
_preview_last: dict | None = None


def _run_club_preview(club_url: str) -> None:
    global _preview_running, _preview_last
    try:
        with SessionLocal() as db:
            _preview_last = {"rows": scrape_club.preview_club_teams(db, club_url)}
    except httpx.HTTPError:
        log.exception("Club preview fetch failed: %s", club_url)
        _preview_last = {"error": "unreachable"}
    except ValueError:
        log.exception("No teams on club page: %s", club_url)
        _preview_last = {"error": "not_a_club"}
    except Exception:
        log.exception("Club preview crashed: %s", club_url)
        _preview_last = {"error": "failed"}
    finally:
        _preview_running = False


@router.post("/club-preview", status_code=status.HTTP_202_ACCEPTED)
async def club_preview(
    payload: ClubPreviewIn, _admin_id: RequireAdmin, background_tasks: BackgroundTasks
) -> dict[str, str]:
    global _preview_running, _preview_last
    if _preview_running:
        raise HTTPException(status.HTTP_409_CONFLICT, "Club preview already running")
    _preview_running = True
    _preview_last = None
    background_tasks.add_task(_run_club_preview, str(payload.club_url))
    return {"status": "started"}


@router.get("/club-preview/status", response_model=ClubPreviewStatusOut)
async def club_preview_status(_admin_id: RequireAdmin) -> ClubPreviewStatusOut:
    return ClubPreviewStatusOut(running=_preview_running, **(_preview_last or {}))


def _check_league_source(db: Session, manual_league_id: int | None, team_url: str | None, league_url: str | None) -> None:
    """A team has one league source: a manual league, or ibasketball (the DB CHECK says the same)."""
    if manual_league_id is None:
        return
    if team_url or league_url:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "A manual league and ibasketball URLs exclude each other")
    if db.get(ManualLeague, manual_league_id) is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"Manual league {manual_league_id} not found")


def new_team(db: Session, data: dict) -> Team:
    """The one creation path: club import (POST /teams) and an approved team request. Adds, never commits."""
    _check_league_source(db, data.get("manual_league_id"), data.get("ibasketball_team_url"), data.get("ibasketball_league_url"))
    if data.get("club"):
        get_or_create_club(db, data["club"])  # teams.club is an FK to clubs.name
    team = Team(**data, slug=_unique_slug(db, _slugify(data["name"])))
    db.add(team)
    return team


@router.post("", status_code=status.HTTP_201_CREATED, response_model=TeamOut)
def create_team(payload: TeamCreate, _admin_id: RequireAdmin, db: DbSession) -> Team:
    team = new_team(db, _stringify_urls(payload.model_dump(exclude_none=True)))
    db.commit()
    db.refresh(team)
    return team


class TeamDuplicateIn(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


# TeamUpdate is exactly the admin-editable profile, so the copy never inherits scrape bookkeeping.
_NOT_DUPLICATED = {"name", "name_en", "ibasketball_team_url", "ibasketball_league_url", "manual_league_id"}
_COPIED_PROFILE = TeamUpdate.model_fields.keys() - _NOT_DUPLICATED


@router.post("/{team_id}/duplicate", status_code=status.HTTP_201_CREATED, response_model=TeamOut)
def duplicate_team(
    team_id: int, payload: TeamDuplicateIn, _admin_id: RequireTeamAdmin, admin: RequireAnyAdmin, db: DbSession
) -> Team:
    """An unlinked copy (#760): profile, live roster and the team's own memberships; no games, content or scraper links.
    `name_en` gets a number appended because the public URL is built from it and must differ from the source's."""
    source = get_team_or_404(db, team_id)
    check_club_scope(db, admin, source.club)
    if db.scalar(select(Team.id).where(Team.name == payload.name)) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "כבר קיימת קבוצה בשם הזה")
    data = {field: getattr(source, field) for field in _COPIED_PROFILE} | {"name": payload.name}
    if source.name_en:
        taken = set(db.scalars(select(Team.name_en).where(Team.name_en.is_not(None))))
        number = 2
        while f"{source.name_en[:115]} {number}" in taken:
            number += 1
        data["name_en"] = f"{source.name_en[:115]} {number}"
    copy = new_team(db, data)
    copy.players = [player.duplicate() for player in source.players if player.deleted_at is None]
    db.flush()  # the new id, for the memberships
    db.add_all(
        Membership(user_id=m.user_id, team_id=copy.id, role=m.role)
        for m in db.scalars(select(Membership).where(Membership.team_id == source.id))
    )
    db.commit()
    db.refresh(copy)
    return copy


@router.get("", response_model=list[TeamOut])
def list_teams(db: DbSession) -> list[Team]:
    return list(db.scalars(select(Team)).all())


# approved only: an impostor self-signup must not be promotable to admin
_HAS_APPROVED_GRANT = (
    select(Membership.id).where(Membership.user_id == AdminUser.id, Membership.role.in_(("member", "admin"))).exists()
)


@router.get("/assignable-users", response_model=list[AssignableUserOut])  # before /{team_id}
def list_assignable_users(admin: RequireAnyAdmin, db: DbSession) -> list[AssignableUserOut]:
    """Candidates for "assign admin". No emails: club admins must not see other clubs' contact details."""
    if not (admin.is_full_admin or admin_clubs(db, admin)):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Not allowed to manage admins")
    users = db.execute(
        select(AdminUser.id, AdminUser.username, AdminUser.display_name)
        .where(AdminUser.is_full_admin.is_(False), _HAS_APPROVED_GRANT)
        .order_by(AdminUser.username)
    ).all()
    direct: dict[int, list[int]] = {}
    for user_id, team_id in db.execute(
        select(Membership.user_id, Membership.team_id).where(Membership.role == "admin", Membership.team_id.is_not(None))
    ):
        direct.setdefault(user_id, []).append(team_id)
    return [AssignableUserOut(id=i, username=u, display_name=d, team_ids=direct.get(i, [])) for i, u, d in users]


@router.get("/{team_id}", response_model=TeamOut)
def get_team(team_id: int, db: DbSession) -> Team:
    return get_team_or_404(db, team_id)


@router.patch("/{team_id}", response_model=TeamOut)
def update_team(team_id: int, payload: TeamUpdate, admin: RequireAnyAdmin, db: DbSession) -> Team:
    check_team_scope(db, admin, team_id)
    team = get_team_or_404(db, team_id)
    # FOR NO KEY UPDATE: serialises two PATCHes (or a PATCH and the sync) so the guard below sees current values
    # and the CHECK can't surface as a 500. Not FOR UPDATE, which would block on the sync's key-share lock.
    db.refresh(team, with_for_update={"key_share": True})
    updates = _stringify_urls(payload.model_dump(exclude_unset=True))
    if "club" in updates and updates["club"] != team.club and not admin.is_full_admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only a full admin can change a team's club")
    if updates.get("background") is None:
        updates.pop("background", None)  # column is NOT NULL
    merged = {f: updates.get(f, getattr(team, f)) for f in ("manual_league_id", "ibasketball_team_url", "ibasketball_league_url")}
    _check_league_source(db, merged["manual_league_id"], merged["ibasketball_team_url"], merged["ibasketball_league_url"])
    if merged["manual_league_id"] is not None:
        team.league_url_suggestion = None  # a manual-league team cannot take a suggested ibasketball league
    if updates.get("club"):
        get_or_create_club(db, updates["club"])  # teams.club is an FK to clubs.name
    league_url = updates.get("ibasketball_league_url", team.ibasketball_league_url)
    if league_url != team.ibasketball_league_url:  # changed, not merely re-sent: accepting the suggestion clears it
        team.league_url_overridden = league_url != team.league_url_suggestion
        team.league_url_suggestion = None
    for field, value in updates.items():
        setattr(team, field, value)
    db.commit()
    db.refresh(team)
    return team


@router.delete("/{team_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_team(team_id: int, _admin_id: RequireAdmin, db: DbSession) -> None:
    team = get_team_or_404(db, team_id)
    db.delete(team)
    db.commit()


@router.get("/{team_id}/admins", response_model=list[AdminOut])
def list_team_admins(team_id: int, admin: RequireAnyAdmin, db: DbSession) -> list[AdminOut]:
    team = get_team_or_404(db, team_id)
    check_admin_grant(db, admin, team, "team")
    # Guarded: `club == None` would match every team-scope row (club IS NULL).
    scope = Membership.team_id == team.id if team.club is None else or_(Membership.team_id == team.id, Membership.club == team.club)
    rows = db.execute(
        select(AdminUser.id, AdminUser.username, AdminUser.display_name, AdminUser.email, Membership.club)
        .join(Membership, Membership.user_id == AdminUser.id)
        .where(Membership.role == "admin", scope)
        .order_by(AdminUser.id)
    )
    return [AdminOut(id=i, username=u, display_name=d, email=e, club=c) for i, u, d, e, c in rows]


@router.post("/{team_id}/admins", status_code=status.HTTP_201_CREATED, response_model=AdminOut)
def create_team_admin(team_id: int, payload: AdminCreate, _admin_id: RequireAdmin, db: DbSession) -> AdminOut:
    team = get_team_or_404(db, team_id)
    if payload.scope == "club" and team.club is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "לקבוצה אין מועדון")
    if db.scalar(select(AdminUser).where(AdminUser.username == payload.username)) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "שם המשתמש כבר קיים")
    if payload.email and db.scalar(select(AdminUser).where(AdminUser.email == payload.email)) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "האימייל כבר קיים")
    # ponytail: a same-instant duplicate hits the unique index as a 500; catch IntegrityError if it ever matters
    user = AdminUser(username=payload.username, email=payload.email, password_hash=hash_password(payload.password))
    club = team.club if payload.scope == "club" else None
    user.memberships.append(Membership(team_id=team_id if club is None else None, club=club, role="admin"))
    db.add(user)
    db.commit()
    return AdminOut(id=user.id, username=user.username, display_name=user.display_name, email=user.email, club=club)


def _grant_filter(user_id: int, team: Team, scope: str):
    if scope == "club":
        return Membership.user_id == user_id, Membership.club == team.club
    return Membership.user_id == user_id, Membership.team_id == team.id


@router.delete("/{team_id}/admins/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_team_admin(
    team_id: int, user_id: int, admin: RequireAnyAdmin, db: DbSession, scope: Literal["team", "club"] = "team"
) -> None:
    """Revokes one admin grant. The account and its other grants stay. Full admins have no rows: unreachable."""
    team = get_team_or_404(db, team_id)
    check_admin_grant(db, admin, team, scope)
    if scope == "club" and team.club is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Admin not found")
    grant = db.scalar(select(Membership).where(*_grant_filter(user_id, team, scope), Membership.role == "admin"))
    if grant is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Admin not found")
    db.delete(grant)
    db.commit()


@router.put("/{team_id}/admins/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
def assign_team_admin(
    team_id: int, user_id: int, admin: RequireAnyAdmin, db: DbSession, payload: AssignIn | None = None
) -> None:
    """Make an existing account an admin of this team (or its club). Adds a grant; other grants stay."""
    scope = payload.scope if payload else "team"
    team = get_team_or_404(db, team_id)
    check_admin_grant(db, admin, team, scope)
    if scope == "club" and team.club is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "לקבוצה אין מועדון")
    # is_full_admin false keeps full admins unreachable: this can never create or demote a full admin.
    user = db.scalar(
        select(AdminUser).where(AdminUser.id == user_id, AdminUser.is_full_admin.is_(False), _HAS_APPROVED_GRANT)
    )
    if user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Admin not found")
    grant = db.scalar(select(Membership).where(*_grant_filter(user_id, team, scope)))
    if grant is None:
        grant = Membership(user_id=user_id, team_id=team.id if scope == "team" else None, club=team.club if scope == "club" else None)
        db.add(grant)
    grant.role = "admin"
    db.commit()
