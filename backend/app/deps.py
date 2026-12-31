import logging
from typing import Annotated, Literal

import sentry_sdk
from fastapi import Depends, HTTPException, Request, status
from sqlalchemy import ColumnElement, Select, exists, or_, select
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import AdminUser, Club, Game, League, ManualLeague, Membership, Player, Team
from app.security import password_fingerprint

DbSession = Annotated[Session, Depends(get_db)]

log = logging.getLogger(__name__)


def client_ip(request: Request) -> str:
    # ponytail: XFF trusted only because the backend isn't publicly exposed (prod compose
    # publishes only `web`); Caddy sets it to `{client_ip}`, the real client resolved through
    # `trusted_proxies` (the Coolify proxy), so the single rightmost entry is the client.
    xff = request.headers.get("x-forwarded-for")
    if xff:
        return xff.split(",")[-1].strip()
    return request.client.host if request.client else "unknown"


def optional_user(request: Request, db: DbSession) -> AdminUser | None:
    """The logged-in account (admin or not), or None for an anonymous visitor."""
    user_id = request.session.get("admin_id")
    user = db.get(AdminUser, user_id) if user_id is not None else None
    if (
        user is None
        or request.session.get("pw") != password_fingerprint(user.password_hash)
        or request.session.get("sv") != user.session_version
    ):
        return None
    db.info["audit_actor"] = (user.id, user.username)  # read by the audit_log after_flush listener
    sentry_sdk.set_user({"id": user.id})  # id only: username can be a Google display name (PII)
    return user


OptionalUser = Annotated[AdminUser | None, Depends(optional_user)]


def current_user(user: OptionalUser) -> AdminUser:
    """Any logged-in account, with or without admin rights. Raises 401 if no valid session exists."""
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated")
    return user


RequireUser = Annotated[AdminUser, Depends(current_user)]


def is_admin(db: Session, user: AdminUser) -> bool:
    if user.is_full_admin:
        return True
    return db.scalar(select(exists().where(Membership.user_id == user.id, Membership.role == "admin"))) is True


def current_admin(request: Request, user: RequireUser, db: DbSession) -> AdminUser:
    """Dependency for admin routes: a logged-in user holding an admin grant, else 403 (a player is not an admin)."""
    if not is_admin(db, user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin required")
    if request.method not in {"GET", "HEAD", "OPTIONS"}:
        log.info("admin write admin_id=%s %s %s", user.id, request.method, request.url.path)
    return user


RequireAnyAdmin = Annotated[AdminUser, Depends(current_admin)]


def _admin_club_names(user_id: int) -> Select:
    return select(Membership.club).where(
        Membership.user_id == user_id, Membership.role == "admin", Membership.club.is_not(None)
    )


def admin_clubs(db: Session, user: AdminUser) -> list[str]:
    return list(db.scalars(_admin_club_names(user.id)))


def admin_team_ids(db: Session, user: AdminUser) -> list[int] | None:
    """Team ids the user may write: None = every team (full admin), [] = none."""
    if user.is_full_admin:
        return None
    direct = select(Membership.team_id).where(
        Membership.user_id == user.id, Membership.role == "admin", Membership.team_id.is_not(None)
    )
    # NULL guards: `Team.club IN (...)` never matches a NULL club, and the subqueries drop NULL rows, so a
    # clubless team can't leak to club admins (the `club == None` trap from #242).
    club_teams = Team.club.in_(_admin_club_names(user.id))
    return list(db.scalars(select(Team.id).where(or_(Team.id.in_(direct), club_teams))))


def can_write_team(db: Session, user: AdminUser | None, team_id: int) -> bool:
    """The single place the scope rule lives: team admins touch their team, club admins their club's teams."""
    if user is None:
        return False
    scope = admin_team_ids(db, user)
    return scope is None or team_id in scope


def member_team_ids(db: Session, user: AdminUser) -> list[int] | None:
    """Teams whose private content (playbook #439, practices #440) the user may see: None = every team (full admin).

    Admins (team, or club via the team's club), team-scoped member/admin grants, and linked roster players while the user holds a
    member/admin grant covering that team (#365, #503). A club-level member grant does not count on its own."""
    admin_ids = admin_team_ids(db, user)
    if admin_ids is None:
        return None
    granted = select(Membership.team_id).where(
        Membership.user_id == user.id, Membership.role.in_(("member", "admin")), Membership.team_id.is_not(None)
    )
    linked = select(Player.team_id).where(Player.id.in_(self_editable_player_ids(db, user)))
    return sorted({*admin_ids, *db.scalars(granted), *db.scalars(linked)})


def can_view_team_private(db: Session, user: AdminUser | None, team_id: int) -> bool:
    if user is None:
        return False
    ids = member_team_ids(db, user)
    return ids is None or team_id in ids


def check_team_scope(db: Session, admin: AdminUser, team_id: int) -> None:
    if not can_write_team(db, admin, team_id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not allowed for this team")


def check_standings_scope(db: Session, admin: AdminUser, league_name: str) -> None:
    """Who may write a league's standings rows: a full admin always; a scoped admin only a manual league that one of
    their teams is attached to. A name that is also a synced `League` is full-admin only, because the nightly sync
    could write that table; renaming the manual league is the way out. Names compare exactly."""
    if admin.is_full_admin:
        return
    attached = db.scalar(
        select(Team.id)
        .join(ManualLeague, ManualLeague.id == Team.manual_league_id)
        .where(
            Team.id.in_(admin_team_ids(db, admin)),
            ManualLeague.name == league_name,
            ~exists().where(League.name == ManualLeague.name),
        )
        .limit(1)
    )
    if attached is None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=f"Not allowed for league {league_name!r}")


def check_admin_grant(db: Session, admin: AdminUser, team: Team, scope: Literal["team", "club"]) -> None:
    """Who may grant or revoke admin on `team`: a full admin always; a club admin only team-scope grants on
    teams of their own club. Never club grants, never outside the club."""
    if admin.is_full_admin:
        return
    if scope == "team" and team.club is not None and team.club in admin_clubs(db, admin):
        return
    raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not allowed to manage admins for this team")


def can_admin_club(db: Session, user: AdminUser, club: str | None) -> bool:
    """Full admin, or an admin grant on this club."""
    return user.is_full_admin or (club is not None and club in admin_clubs(db, user))


def check_club_scope(db: Session, admin: AdminUser, club: str | None) -> None:
    if not can_admin_club(db, admin, club):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=f"Not allowed for club {club!r}")


def check_membership_scope(db: Session, admin: AdminUser, row: Membership) -> None:
    """Who may approve a request or remove a request/member: a team's by whoever may write that team, a club's by that club's admin or a full admin."""
    if row.team_id is not None:
        check_team_scope(db, admin, row.team_id)
    else:
        check_club_scope(db, admin, row.club)


def covering_grant(team: Team) -> ColumnElement[bool]:
    """True for users holding a member/admin grant on this team or its club (a NULL club never matches, #242)."""
    scope = Membership.team_id == team.id
    if team.club is not None:
        scope = or_(scope, Membership.club == team.club)
    return (
        select(Membership.id)
        .where(Membership.user_id == AdminUser.id, Membership.role.in_(("member", "admin")), scope)
        .exists()
    )


def has_covering_grant(db: Session, user_id: int, team: Team) -> bool:
    return db.scalar(select(AdminUser.id).where(AdminUser.id == user_id, covering_grant(team))) is not None


def self_editable_player_ids(db: Session, user: AdminUser) -> list[int]:
    """Ids of the user's linked players whose team they still hold a member/admin grant on (#365)."""
    players = db.scalars(select(Player).where(Player.user_id == user.id, Player.deleted_at.is_(None)).order_by(Player.id))
    # ponytail: one grant query per linked player; a user is linked to one or two rows. Use a correlated join if that grows.
    return [p.id for p in players if has_covering_grant(db, user.id, p.team)]


SELF_EDITABLE_PLAYER_FIELDS = {"name", "name_en"}


def can_edit_player(db: Session, user: AdminUser | None, player: Player) -> bool:
    """Team writers, or the linked user while they hold a live grant covering the team (#365)."""
    if user is None:
        return False
    return can_write_team(db, user, player.team_id) or (
        player.user_id == user.id and has_covering_grant(db, user.id, player.team)
    )


def is_team_coach(db: Session, user: AdminUser | None, team: Team) -> bool:
    """A user linked to a live coach row (#472) of `team` who still holds a grant covering it. Briefing rights only
    (#670): never folded into `can_write_team` or `can_edit_player`."""
    if user is None:
        return False
    coach_id = db.scalar(
        select(Player.id).where(
            Player.team_id == team.id,
            Player.user_id == user.id,
            Player.is_coach.is_(True),
            Player.deleted_at.is_(None),
        )
    )
    return coach_id is not None and has_covering_grant(db, user.id, team)


def can_access_player_briefing(db: Session, user: AdminUser | None, player: Player) -> bool:
    """Private briefing (#670): whoever `can_edit_player`, or a coach of the player's team."""
    return can_edit_player(db, user, player) or is_team_coach(db, user, player.team)


def can_edit_team_briefing(db: Session, user: AdminUser | None, team: Team) -> bool:
    """Game video briefings (#658): whoever may write the team, or a coach of it (#670)."""
    return can_write_team(db, user, team.id) or is_team_coach(db, user, team)


def check_player_self_or_team_admin(
    db: Session, user: AdminUser, player: Player, fields: frozenset[str] | set[str] = frozenset()
) -> None:
    """Whoever may write the player's team may do anything; the linked user only edits `SELF_EDITABLE_PLAYER_FIELDS`
    (and photos, which pass no fields) of their own row (#329), and only while they hold a live member/admin
    grant covering the team (#365)."""
    if can_write_team(db, user, player.team_id):
        return
    if not can_edit_player(db, user, player):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not allowed for this team")
    blocked = sorted(set(fields) - SELF_EDITABLE_PLAYER_FIELDS)
    if blocked:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail=f"Only an admin can change: {', '.join(blocked)}"
        )


def require_admin(admin: RequireAnyAdmin) -> int:
    """Full admin only. Fail-closed default for every route not explicitly opened to scoped admins."""
    if not admin.is_full_admin:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Full admin required")
    return admin.id


RequireAdmin = Annotated[int, Depends(require_admin)]


def check_not_last_full_admin(db: Session, user: AdminUser) -> None:
    """409 when `user` is the only full admin left. Locks the full-admin rows so two concurrent deletes can't both pass."""
    if not user.is_full_admin:
        return
    full_admin_ids = db.scalars(select(AdminUser.id).where(AdminUser.is_full_admin.is_(True)).with_for_update()).all()
    if len(full_admin_ids) <= 1:
        raise HTTPException(status.HTTP_409_CONFLICT, "לא ניתן למחוק את המנהל הראשי האחרון")


def require_team_admin(team_id: int, admin: RequireAnyAdmin, db: DbSession) -> int:
    """Full admin, or an admin whose scope covers `team_id` (taken from the route's path param)."""
    check_team_scope(db, admin, team_id)
    return admin.id


RequireTeamAdmin = Annotated[int, Depends(require_team_admin)]


def require_team_briefing_editor(team_id: int, user: RequireUser, db: DbSession) -> int:
    """`require_team_admin`, widened to the team's coaches (#670). A dependency, so it runs before body validation."""
    team = db.get(Team, team_id)
    if team is None or not can_edit_team_briefing(db, user, team):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=f"Not allowed to edit team {team_id} briefings")
    return user.id


RequireTeamBriefingEditor = Annotated[int, Depends(require_team_briefing_editor)]


def require_club_manager(admin: RequireAnyAdmin, db: DbSession) -> AdminUser:
    """Full admin, or an admin of at least one club."""
    if not (admin.is_full_admin or admin_clubs(db, admin)):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Club admin required")
    return admin


RequireClubManager = Annotated[AdminUser, Depends(require_club_manager)]


def require_club_admin(club_id: int, admin: RequireAnyAdmin, db: DbSession) -> int:
    """Full admin, or an admin of the club `club_id` (taken from the route's path param)."""
    check_club_scope(db, admin, get_club_or_404(db, club_id).name)
    return admin.id


def can_view_stats(db: Session, user: AdminUser) -> bool:
    """Stats are for full admins and anyone holding an approved (member/admin) grant on any team or club (#249)."""
    if user.is_full_admin:
        return True
    approved = Membership.user_id == user.id, Membership.role.in_(("member", "admin"))
    return db.scalar(select(exists().where(*approved))) is True


def require_uploader(user: RequireUser, db: DbSession) -> AdminUser:
    """Admins, plus users linked to a roster player of a team they still hold a grant on (they upload their own photo)."""
    if not (is_admin(db, user) or self_editable_player_ids(db, user)):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin required")
    return user


RequireUploader = Annotated[AdminUser, Depends(require_uploader)]


def require_stats_viewer(user: RequireUser, db: DbSession) -> AdminUser:
    if not can_view_stats(db, user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Stats are for approved members")
    return user


RequireStatsViewer = Annotated[AdminUser, Depends(require_stats_viewer)]


def require_team_member(team_id: int, user: RequireUser, db: DbSession) -> AdminUser:
    if not can_view_team_private(db, user, team_id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Team members only")
    return user


RequireTeamMember = Annotated[AdminUser, Depends(require_team_member)]


def get_team_or_404(db: Session, team_id: int) -> Team:
    team = db.get(Team, team_id)
    if team is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Team {team_id} not found")
    return team


def get_club_or_404(db: Session, club_id: int) -> Club:
    club = db.get(Club, club_id)
    if club is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Club {club_id} not found")
    return club


def get_game_or_404(db: Session, team_id: int, game_id: int) -> Game:
    game = db.scalar(select(Game).where(Game.id == game_id, Game.team_id == team_id))
    if game is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Game not found")
    return game
