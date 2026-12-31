from datetime import UTC, date, datetime

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import scrape_club
from app.models import (
    AdminUser,
    Club,
    ManualLeague,
    Membership,
    Player,
    PlayerImage,
    PlayerVideo,
    Team,
)
from app.routers import teams as teams_router


def _create_team(admin_client: TestClient, name: str, **extra: str) -> dict:
    response = admin_client.post("/teams", json={"name": name, **extra})
    assert response.status_code == 201, response.text
    return response.json()


def test_create_team_sets_unique_slug(admin_client: TestClient) -> None:
    first = _create_team(admin_client, "Team A")
    second = _create_team(admin_client, "Team A!!")
    assert first["slug"] == "team-a"
    assert second["slug"] == "team-a-2"


def test_create_team_rejects_invalid_hex_color(admin_client: TestClient) -> None:
    response = admin_client.post("/teams", json={"name": "Team B", "primary_color": "blue"})
    assert response.status_code == 422


def test_create_team_rejects_invalid_url(admin_client: TestClient) -> None:
    response = admin_client.post("/teams", json={"name": "Team C", "facebook_url": "not a url"})
    assert response.status_code == 422


def test_twitter_url_round_trips(admin_client: TestClient) -> None:
    created = _create_team(admin_client, "Team T", twitter_url="https://x.com/club")
    assert admin_client.get(f"/teams/{created['id']}").json()["twitter_url"] == "https://x.com/club"
    admin_client.patch(f"/teams/{created['id']}", json={"twitter_url": "https://x.com/club2"})
    assert admin_client.get(f"/teams/{created['id']}").json()["twitter_url"] == "https://x.com/club2"


def test_wikipedia_url_round_trips(admin_client: TestClient) -> None:
    created = _create_team(admin_client, "Team W", wikipedia_url="https://he.wikipedia.org/wiki/X")
    assert admin_client.get(f"/teams/{created['id']}").json()["wikipedia_url"] == "https://he.wikipedia.org/wiki/X"
    admin_client.patch(f"/teams/{created['id']}", json={"wikipedia_url": "https://en.m.wikipedia.org/wiki/Y"})
    assert admin_client.get(f"/teams/{created['id']}").json()["wikipedia_url"] == "https://en.m.wikipedia.org/wiki/Y"


@pytest.mark.parametrize(
    "url",
    [
        "https://example.com/wiki/X",
        "http://he.wikipedia.org/wiki/X",
        "https://he.wikipedia.org.evil.com/wiki/X",
        r"https://evil.com\@he.wikipedia.org/",
    ],
)
def test_wikipedia_url_rejects_non_wikipedia(admin_client: TestClient, url: str) -> None:
    response = admin_client.post("/teams", json={"name": "Team V", "wikipedia_url": url})
    assert response.status_code == 422


def test_create_team_rejects_invalid_twitter_url(admin_client: TestClient) -> None:
    response = admin_client.post("/teams", json={"name": "Team U", "twitter_url": "not a url"})
    assert response.status_code == 422


def test_create_team_rejects_oversized_field(admin_client: TestClient) -> None:
    response = admin_client.post("/teams", json={"name": "Team D", "home_court_address": "x" * 301})
    assert response.status_code == 422


def test_about_round_trips_and_clears(admin_client: TestClient) -> None:
    created = _create_team(admin_client, "Team A", about="שורה 1\nשורה 2", about_en="Line")
    got = admin_client.get(f"/teams/{created['id']}").json()
    assert (got["about"], got["about_en"]) == ("שורה 1\nשורה 2", "Line")
    admin_client.patch(f"/teams/{created['id']}", json={"about": None})
    got = admin_client.get(f"/teams/{created['id']}").json()
    assert got["about"] is None
    assert got["about_en"] == "Line"


def test_about_rejects_oversized(admin_client: TestClient) -> None:
    response = admin_client.post("/teams", json={"name": "Team B", "about": "x" * 5001})
    assert response.status_code == 422


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("POST", "/teams"),
        ("POST", "/teams/club-preview"),
        ("GET", "/teams/club-preview/status"),
        ("PATCH", "/teams/1"),
        ("DELETE", "/teams/1"),
    ],
)
def test_write_routes_require_admin(client: TestClient, method: str, path: str) -> None:
    response = client.request(method, path, json={"name": "Nope"})
    assert response.status_code == 401


def test_list_and_get_team_are_public(admin_client: TestClient, client: TestClient) -> None:
    created = _create_team(admin_client, "Team D")

    list_response = client.get("/teams")
    assert list_response.status_code == 200
    assert any(team["id"] == created["id"] for team in list_response.json())

    get_response = client.get(f"/teams/{created['id']}")
    assert get_response.status_code == 200
    assert get_response.json() == created


def test_get_missing_team_404(client: TestClient) -> None:
    response = client.get("/teams/999999")
    assert response.status_code == 404


def test_update_team_partial_keeps_slug(admin_client: TestClient) -> None:
    created = _create_team(admin_client, "Team E")

    response = admin_client.patch(f"/teams/{created['id']}", json={"name": "Team E Renamed"})
    assert response.status_code == 200
    updated = response.json()
    assert updated["name"] == "Team E Renamed"
    assert updated["slug"] == created["slug"]


def test_delete_team_removes_it(admin_client: TestClient, client: TestClient) -> None:
    created = _create_team(admin_client, "Team F")

    delete_response = admin_client.delete(f"/teams/{created['id']}")
    assert delete_response.status_code == 204

    get_response = client.get(f"/teams/{created['id']}")
    assert get_response.status_code == 404


@pytest.mark.parametrize("field", ["facebook_url", "logo_url"])
@pytest.mark.parametrize("value", ["javascript:alert(1)", "data:text/html,<script>alert(1)</script>"])
def test_update_team_rejects_non_http_scheme(admin_client: TestClient, field: str, value: str) -> None:
    created = _create_team(admin_client, "Team S")
    assert admin_client.patch(f"/teams/{created['id']}", json={field: value}).status_code == 422


@pytest.mark.parametrize("field", ["ibasketball_team_url", "ibasketball_league_url"])
@pytest.mark.parametrize(
    "value",
    [
        "http://db:5432/",
        "http://169.254.169.254/latest/meta-data/",
        "https://evil.com/league/1/",
        "http://ibasketball.co.il/league/1/",
        "https://evil.com\\@ibasketball.co.il/league/1/",
        "https://ibasketball.co.il:8080/league/1/",
    ],
)
def test_update_team_rejects_non_ibasketball_host(admin_client: TestClient, field: str, value: str) -> None:
    created = _create_team(admin_client, "Team H")
    assert admin_client.patch(f"/teams/{created['id']}", json={field: value}).status_code == 422


def test_ibasketball_urls_accept_real_hosts(admin_client: TestClient) -> None:
    team_url = "https://ibasketball.co.il/team/12345-x/"
    league_url = "https://www.ibasketball.co.il/league/2026-1/"
    created = _create_team(
        admin_client, "Team R", ibasketball_team_url=team_url, ibasketball_league_url=league_url
    )
    got = admin_client.get(f"/teams/{created['id']}").json()
    assert got["ibasketball_team_url"] == team_url
    assert got["ibasketball_league_url"] == league_url


def test_background_defaults_and_round_trips(admin_client: TestClient) -> None:
    created = _create_team(admin_client, "Team BG")
    url = f"/teams/{created['id']}"
    assert admin_client.get(url).json()["background"] == "hoop-1"
    admin_client.patch(url, json={"background": "hoop-2"})
    assert admin_client.get(url).json()["background"] == "hoop-2"
    assert admin_client.patch(url, json={"background": None}).status_code == 200
    assert admin_client.get(url).json()["background"] == "hoop-2"


def test_rejects_unknown_background(admin_client: TestClient) -> None:
    assert admin_client.post("/teams", json={"name": "Team X", "background": "nope"}).status_code == 422
    created = _create_team(admin_client, "Team Y")
    assert admin_client.patch(f"/teams/{created['id']}", json={"background": "nope"}).status_code == 422
    for bad in ("javascript:alert(1)", "https://example.com/" + "a" * 500):
        assert admin_client.patch(f"/teams/{created['id']}", json={"background": bad}).status_code == 422


def test_background_accepts_image_url(admin_client: TestClient) -> None:
    created = _create_team(admin_client, "Team Z")
    url = f"/teams/{created['id']}"
    bg = "https://cdn.example.com/bg.jpg"
    assert admin_client.patch(url, json={"background": bg}).status_code == 200
    assert admin_client.get(url).json()["background"] == bg


def test_club_preview_rejects_non_ibasketball_url(admin_client: TestClient) -> None:
    response = admin_client.post(
        "/teams/club-preview", json={"club_url": "https://example.com/club/1/"}
    )
    assert response.status_code == 422


URL = {"club_url": "https://ibasketball.co.il/club/1/"}


def test_club_preview_runs_in_background_and_reports_error_on_fetch_failure(
    admin_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def boom(url: str) -> str:
        raise httpx.ConnectError("down")

    monkeypatch.setattr(scrape_club, "_get_page", boom)
    assert admin_client.post("/teams/club-preview", json=URL).status_code == 202
    assert admin_client.get("/teams/club-preview/status").json() == {
        "running": False,
        "rows": None,
        "error": "unreachable",
    }


def test_club_preview_status_reports_not_a_club_on_value_error(
    admin_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(scrape_club, "_get_page", lambda url: "<div>nothing</div>")
    admin_client.post("/teams/club-preview", json=URL)
    assert admin_client.get("/teams/club-preview/status").json()["error"] == "not_a_club"


def test_club_preview_status_returns_rows(
    admin_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    row = {
        "name": "A",
        "ibasketball_team_url": "https://ibasketball.co.il/team/1-a/",
        "ibasketball_league_url": None,
        "league_name": "L",
        "home_court_address": None,
        "logo_url": None,
    }
    monkeypatch.setattr(scrape_club, "preview_club_teams", lambda db, url: [row])
    admin_client.post("/teams/club-preview", json=URL)
    assert admin_client.get("/teams/club-preview/status").json() == {
        "running": False,
        "rows": [row],
        "error": None,
    }


def test_club_preview_returns_409_when_already_running(
    admin_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(teams_router, "_preview_running", True)
    assert admin_client.post("/teams/club-preview", json=URL).status_code == 409


def test_team_club_round_trips(admin_client: TestClient) -> None:
    created = admin_client.post("/teams", json={"name": "A", "club": "  Gush "})
    assert created.status_code == 201
    assert created.json()["club"] == "Gush"
    url = f"/teams/{created.json()['id']}"
    assert admin_client.patch(url, json={"club": None}).json()["club"] is None
    assert admin_client.patch(url, json={"club": ""}).status_code == 422


@pytest.mark.parametrize("via", ["create", "update"])
def test_setting_team_club_creates_club_row(admin_client: TestClient, db_session: Session, via: str) -> None:
    # Postgres enforces teams.club -> clubs.name; SQLite doesn't, so assert the row directly.
    def set_club(name: str) -> None:
        if via == "create":
            assert admin_client.post("/teams", json={"name": name, "club": "New"}).status_code == 201
        else:
            team_id = _create_team(admin_client, name)["id"]
            assert admin_client.patch(f"/teams/{team_id}", json={"club": "New"}).status_code == 200

    set_club("First")
    set_club("Second")

    assert [c.name for c in db_session.query(Club).all()] == ["New"]


def test_patch_changing_league_url_marks_it_overridden(admin_client: TestClient, db_session: Session) -> None:
    team_id = _create_team(admin_client, "L", ibasketball_league_url="https://ibasketball.co.il/league/a/")["id"]

    admin_client.patch(
        f"/teams/{team_id}", json={"ibasketball_league_url": "https://ibasketball.co.il/league/a/", "logo_url": "https://x.test/l.png"}
    )
    assert db_session.get(Team, team_id).league_url_overridden is False

    admin_client.patch(f"/teams/{team_id}", json={"ibasketball_league_url": "https://ibasketball.co.il/league/b/"})
    db_session.expire_all()
    assert db_session.get(Team, team_id).league_url_overridden is True


def test_patch_accepting_league_suggestion_clears_override(admin_client: TestClient, db_session: Session) -> None:
    new = "https://ibasketball.co.il/league/b/"
    team_id = _create_team(admin_client, "L", ibasketball_league_url="https://ibasketball.co.il/league/a/")["id"]
    team = db_session.get(Team, team_id)
    team.league_url_overridden, team.league_url_suggestion = True, new
    db_session.commit()

    assert admin_client.patch(f"/teams/{team_id}", json={"ibasketball_league_url": new}).status_code == 200

    db_session.expire_all()
    team = db_session.get(Team, team_id)
    assert (team.league_url_overridden, team.league_url_suggestion) == (False, None)
    assert admin_client.get(f"/teams/{team_id}").json()["league_url_suggestion"] is None


def _manual_league(db_session: Session) -> int:
    league = ManualLeague(name="Friends", season=2026)
    db_session.add(league)
    db_session.commit()
    return league.id


_TEAM_URL = "https://ibasketball.co.il/team/1-x/"
_LEAGUE_URL = "https://ibasketball.co.il/league/a/"


@pytest.mark.parametrize("field", ["ibasketball_team_url", "ibasketball_league_url"])
@pytest.mark.parametrize("how", ["create", "attach_to_linked", "add_url_to_attached"])
def test_manual_league_excludes_ibasketball_urls(
    admin_client: TestClient, db_session: Session, field: str, how: str
) -> None:
    league_id = _manual_league(db_session)
    url = _TEAM_URL if field == "ibasketball_team_url" else _LEAGUE_URL
    if how == "create":
        assert admin_client.post("/teams", json={"name": "N", field: url, "manual_league_id": league_id}).status_code == 422
        assert db_session.query(Team).count() == 0
        return
    if how == "attach_to_linked":
        team = _create_team(admin_client, "N", **{field: url})
        response = admin_client.patch(f"/teams/{team['id']}", json={"manual_league_id": league_id})
    else:
        team = _create_team(admin_client, "N", manual_league_id=league_id)
        response = admin_client.patch(f"/teams/{team['id']}", json={field: url})
    assert response.status_code == 422
    assert admin_client.get(f"/teams/{team['id']}").json() == team


def test_patch_swaps_urls_for_manual_league_in_one_request(admin_client: TestClient, db_session: Session) -> None:
    league_id = _manual_league(db_session)
    team = _create_team(admin_client, "N", ibasketball_team_url=_TEAM_URL, ibasketball_league_url=_LEAGUE_URL)
    row = db_session.get(Team, team["id"])
    row.league_url_suggestion = "https://ibasketball.co.il/league/b/"
    db_session.commit()
    response = admin_client.patch(
        f"/teams/{team['id']}",
        json={"ibasketball_team_url": None, "ibasketball_league_url": None, "manual_league_id": league_id},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["manual_league_id"] == league_id
    assert body["ibasketball_team_url"] is None
    assert body["league_url_suggestion"] is None


def test_team_admin_attaches_and_detaches_manual_league(
    team_admin_client: TestClient, db_session: Session, own_team: Team
) -> None:
    league_id = _manual_league(db_session)
    on = team_admin_client.patch(f"/teams/{own_team.id}", json={"manual_league_id": league_id})
    assert on.status_code == 200
    assert on.json()["manual_league_id"] == league_id
    off = team_admin_client.patch(f"/teams/{own_team.id}", json={"manual_league_id": None})
    assert off.json()["manual_league_id"] is None


def test_unknown_manual_league_is_422(admin_client: TestClient) -> None:
    response = admin_client.post("/teams", json={"name": "N", "manual_league_id": 999})
    assert response.status_code == 422
    assert "999" in response.text


def test_db_check_rejects_linked_team_with_manual_league(db_session: Session) -> None:
    league_id = _manual_league(db_session)
    db_session.add(Team(name="X", slug="x", ibasketball_league_url=_LEAGUE_URL, manual_league_id=league_id))
    with pytest.raises(IntegrityError):
        db_session.commit()


def _duplicate(client: TestClient, team_id: int, name: str = "Copy") -> "httpx.Response":
    return client.post(f"/teams/{team_id}/duplicate", json={"name": name})


def test_duplicate_team_copies_profile_and_unlinks(admin_client: TestClient, db_session: Session) -> None:
    profile = {
        "club": "Gush",
        "primary_color": "#112233",
        "secondary_color": "#445566",
        "logo_url": "https://x.test/logo.png",
        "background": "hoop-2",
        "home_court_address": "Alon Shvut",
        "about": "About",
        "about_en": "About en",
        "facebook_url": "https://facebook.com/a",
        "instagram_url": "https://instagram.com/a",
        "youtube_url": "https://youtube.com/a",
        "tiktok_url": "https://tiktok.com/a",
        "twitter_url": "https://x.com/a",
        "wikipedia_url": "https://he.wikipedia.org/wiki/A",
    }
    source = _create_team(
        admin_client,
        "Team A",
        name_en="Team A",
        ibasketball_team_url="https://ibasketball.co.il/team/a/",
        ibasketball_league_url="https://ibasketball.co.il/league/a/",
        **profile,
    )
    row = db_session.get(Team, source["id"])
    row.league_url_overridden = True
    row.league_url_suggestion = "https://ibasketball.co.il/league/b/"
    row.sync_error = "boom"
    db_session.commit()

    response = _duplicate(admin_client, source["id"], "  Copy  ")

    assert response.status_code == 201, response.text
    copy = db_session.get(Team, response.json()["id"])
    assert copy.id != source["id"]
    assert (copy.name, copy.slug, copy.name_en) == ("Copy", "copy", "Team A 2")
    for field, value in profile.items():
        assert getattr(copy, field) == value, field
    assert copy.ibasketball_team_url is None
    assert copy.ibasketball_league_url is None
    assert copy.manual_league_id is None
    assert copy.league_url_overridden is False
    assert copy.league_url_suggestion is None
    assert copy.sync_error is None
    db_session.refresh(row)
    assert (row.name, row.ibasketball_team_url, row.sync_error) == ("Team A", "https://ibasketball.co.il/team/a/", "boom")


def test_duplicate_team_without_name_en_stays_null(admin_client: TestClient, db_session: Session) -> None:
    source = _create_team(admin_client, "Team A")
    copy = db_session.get(Team, _duplicate(admin_client, source["id"]).json()["id"])
    assert copy.name_en is None


def test_duplicate_team_drops_manual_league(admin_client: TestClient, db_session: Session) -> None:
    league = ManualLeague(name="Friendly", season=2026)
    db_session.add(league)
    db_session.commit()
    source = _create_team(admin_client, "Team A", manual_league_id=league.id)
    copy = db_session.get(Team, _duplicate(admin_client, source["id"]).json()["id"])
    assert copy.manual_league_id is None


def test_duplicate_team_copies_live_roster_with_photos(admin_client: TestClient, db_session: Session) -> None:
    source = _create_team(admin_client, "Team A")
    user = AdminUser(username="dana", password_hash="x")
    db_session.add(user)
    db_session.flush()
    linked = Player(
        team_id=source["id"], name="Dana", name_en="Dana E", jersey_number=7, user_id=user.id,
        birth_date=date(2000, 1, 2), source_url="https://ibasketball.co.il/player/1/", birth_date_checked=True,
    )  # fmt: skip
    coach = Player(team_id=source["id"], name="Coach", is_coach=True)
    removed = Player(team_id=source["id"], name="Gone", deleted_at=datetime(2026, 1, 1))
    db_session.add_all([linked, coach, removed])
    db_session.flush()
    db_session.add_all(
        [
            PlayerImage(player_id=linked.id, url="https://x.test/1.png", focus_x=1.0, focus_y=2.0, zoom=1.5, avatar_url="https://x.test/a1.png"),
            PlayerImage(player_id=linked.id, url="https://x.test/2.png"),
            PlayerVideo(player_id=linked.id, title="V", url="https://youtu.be/x"),
        ]
    )
    db_session.commit()

    copy_id = _duplicate(admin_client, source["id"]).json()["id"]

    players = db_session.scalars(select(Player).where(Player.team_id == copy_id).order_by(Player.id)).all()
    assert [p.name for p in players] == ["Dana", "Coach"]
    dana, copied_coach = players
    assert (dana.name_en, dana.jersey_number, dana.user_id, dana.birth_date) == ("Dana E", 7, user.id, date(2000, 1, 2))
    assert (dana.source_url, dana.birth_date_checked, dana.videos) == (None, False, [])
    assert copied_coach.is_coach is True
    assert [(i.url, i.focus_x, i.focus_y, i.zoom, i.avatar_url) for i in dana.images] == [
        ("https://x.test/1.png", 1.0, 2.0, 1.5, "https://x.test/a1.png"),
        ("https://x.test/2.png", None, None, None, None),
    ]
    assert len(db_session.get(Player, linked.id).images) == 2


def test_duplicate_team_copies_team_memberships_only(admin_client: TestClient, db_session: Session) -> None:
    source = _create_team(admin_client, "Team A", club="Gush")
    users = [AdminUser(username=f"u{i}", password_hash="x") for i in range(4)]
    db_session.add_all(users)
    db_session.flush()
    admin_user, member, pending, club_user = users
    db_session.add_all(
        [
            Membership(user_id=admin_user.id, team_id=source["id"], role="admin"),
            Membership(user_id=member.id, team_id=source["id"], role="member"),
            Membership(user_id=pending.id, team_id=source["id"], role="pending"),
            Membership(user_id=club_user.id, club="Gush", role="admin"),
        ]
    )
    db_session.commit()

    copy_id = _duplicate(admin_client, source["id"]).json()["id"]

    rows = db_session.scalars(select(Membership).where(Membership.team_id == copy_id)).all()
    assert sorted((m.user_id, m.role, m.club) for m in rows) == [
        (admin_user.id, "admin", None),
        (member.id, "member", None),
        (pending.id, "pending", None),
    ]
    assert db_session.scalar(select(func.count()).select_from(Membership).where(Membership.club == "Gush")) == 1
    assert db_session.scalar(select(func.count()).select_from(Membership).where(Membership.team_id == source["id"])) == 3


def test_duplicate_team_copies_no_games_or_content(admin_client: TestClient, db_session: Session) -> None:
    source = _create_team(admin_client, "Team A")
    tid = source["id"]
    when = datetime(2026, 1, 1, 18, tzinfo=UTC).isoformat()
    game = admin_client.post(f"/teams/{tid}/games", json={"opponent_name": "Opp", "scheduled_at": when, "is_home": True})
    assert game.status_code == 201
    assert admin_client.post(f"/teams/{tid}/posts", json={"title": "Hi", "body": "Body"}).status_code == 201

    copy = db_session.get(Team, _duplicate(admin_client, tid).json()["id"])

    assert (copy.games, copy.posts) == ([], [])


@pytest.mark.parametrize("name", ["Team A", "Other", "  Other  "])
def test_duplicate_team_name_taken_is_409(admin_client: TestClient, db_session: Session, name: str) -> None:
    source = _create_team(admin_client, "Team A")
    _create_team(admin_client, "Other")

    response = _duplicate(admin_client, source["id"], name)

    assert response.status_code == 409
    assert db_session.scalar(select(func.count()).select_from(Team)) == 2


def test_duplicate_team_blank_name_is_422(admin_client: TestClient) -> None:
    source = _create_team(admin_client, "Team A")
    assert _duplicate(admin_client, source["id"], "   ").status_code == 422


def test_duplicate_unknown_team_is_404(admin_client: TestClient) -> None:
    assert _duplicate(admin_client, 999).status_code == 404
