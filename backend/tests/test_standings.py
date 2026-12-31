import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models import AdminUser, League, ManualLeague, Membership, Opponent, StandingRow, Team
from app.security import hash_password


def _row(**overrides: object) -> dict:
    data = {
        "league_name": "Liga A",
        "team_name": "Team A",
        "rank": 1,
        "played": 10,
        "won": 8,
        "lost": 2,
        "points_for": 800,
        "points_against": 700,
        "points": 16,
    }
    data.update(overrides)
    return data


def _create_row(admin_client: TestClient, **overrides: object) -> dict:
    response = admin_client.post("/standings", json=_row(**overrides))
    assert response.status_code == 201, response.text
    return response.json()


def test_create_standing_row_requires_admin(client: TestClient) -> None:
    response = client.post("/standings", json=_row())
    assert response.status_code == 401


def test_create_standing_row_as_admin_creates_row(admin_client: TestClient) -> None:
    created = _create_row(admin_client)
    assert created["league_name"] == "Liga A"
    assert created["team_name"] == "Team A"
    assert created["rank"] == 1
    assert created["played"] == 10
    assert created["won"] == 8
    assert created["lost"] == 2
    assert created["points_for"] == 800
    assert created["points_against"] == 700
    assert created["points"] == 16


def test_create_duplicate_league_and_team_returns_409(admin_client: TestClient) -> None:
    _create_row(admin_client)
    response = admin_client.post("/standings", json=_row())
    assert response.status_code == 409


def test_list_standing_rows_is_public(admin_client: TestClient, client: TestClient) -> None:
    _create_row(admin_client)
    response = client.get("/standings")
    assert response.status_code == 200
    assert len(response.json()) == 1


def test_list_standing_rows_includes_matching_opponent_logo(
    admin_client: TestClient, client: TestClient, db_session: Session
) -> None:
    db_session.add(Opponent(name="X", logo_url="https://l/x.png"))
    db_session.commit()
    _create_row(admin_client, team_name="X")
    assert client.get("/standings").json()[0]["logo_url"] == "https://l/x.png"


def test_list_standing_rows_logo_null_without_matching_opponent(
    admin_client: TestClient, client: TestClient
) -> None:
    _create_row(admin_client, team_name="X")
    assert client.get("/standings").json()[0]["logo_url"] is None


def test_list_standing_rows_filters_by_league_name(admin_client: TestClient, client: TestClient) -> None:
    _create_row(admin_client, league_name="Liga A", team_name="Team A")
    _create_row(admin_client, league_name="Liga B", team_name="Team B")

    response = client.get("/standings", params={"league_name": "Liga A"})
    assert response.status_code == 200
    rows = response.json()
    assert len(rows) == 1
    assert rows[0]["league_name"] == "Liga A"


def test_list_standing_rows_ordered_by_rank(admin_client: TestClient, client: TestClient) -> None:
    _create_row(admin_client, league_name="Liga A", team_name="Team C", rank=3)
    _create_row(admin_client, league_name="Liga A", team_name="Team A", rank=1)
    _create_row(admin_client, league_name="Liga A", team_name="Team B", rank=2)

    response = client.get("/standings")
    assert response.status_code == 200
    ranks = [row["rank"] for row in response.json()]
    assert ranks == [1, 2, 3]


def test_get_standing_row_unknown_id_returns_404(client: TestClient) -> None:
    response = client.get("/standings/999999")
    assert response.status_code == 404


def test_patch_standing_row_requires_admin(client: TestClient) -> None:
    # admin_client and client share one underlying TestClient (see conftest.py), so this
    # only checks the auth gate against a non-logged-in client, same as test_teams.py.
    response = client.patch("/standings/1", json={"won": 9})
    assert response.status_code == 401


def test_patch_standing_row_updates_fields(admin_client: TestClient) -> None:
    created = _create_row(admin_client)
    response = admin_client.patch(f"/standings/{created['id']}", json={"won": 9, "points": 18})
    assert response.status_code == 200
    updated = response.json()
    assert updated["won"] == 9
    assert updated["points"] == 18
    assert updated["lost"] == 2  # untouched fields keep their value


def test_patch_standing_row_to_duplicate_key_returns_409(admin_client: TestClient) -> None:
    first = _create_row(admin_client, league_name="Liga A", team_name="Team A")
    second = _create_row(admin_client, league_name="Liga A", team_name="Team B")

    response = admin_client.patch(
        f"/standings/{second['id']}", json={"team_name": first["team_name"]}
    )
    assert response.status_code == 409


def test_delete_standing_row_requires_admin(client: TestClient) -> None:
    response = client.delete("/standings/1")
    assert response.status_code == 401


def test_delete_standing_row_removes_it(admin_client: TestClient, client: TestClient) -> None:
    created = _create_row(admin_client)

    delete_response = admin_client.delete(f"/standings/{created['id']}")
    assert delete_response.status_code == 204

    get_response = client.get(f"/standings/{created['id']}")
    assert get_response.status_code == 404


@pytest.mark.parametrize("field", ["league_name", "rank"])
def test_patch_standing_row_null_field_rejected(
    admin_client: TestClient, db_session: Session, field: str
) -> None:
    created = _create_row(admin_client)

    response = admin_client.patch(f"/standings/{created['id']}", json={field: None})
    assert response.status_code == 422

    db_session.expire_all()
    assert getattr(db_session.get(StandingRow, created["id"]), field) == created[field]


def _manual_league(db: Session, name: str, *teams: Team, season: int = 2026) -> None:
    league = ManualLeague(name=name, season=season)
    db.add(league)
    db.flush()
    for team in teams:
        team.manual_league_id = league.id
    db.commit()


def _seed_row(db: Session, **overrides: object) -> int:
    row = StandingRow(**_row(**overrides))
    db.add(row)
    db.commit()
    return row.id


@pytest.mark.parametrize("client_fixture", ["team_admin_client", "club_admin_client"])
def test_scoped_admin_writes_attached_manual_league(
    client_fixture: str, request: pytest.FixtureRequest, db_session: Session, own_team: Team
) -> None:
    c = request.getfixturevalue(client_fixture)
    _manual_league(db_session, "Liga A", own_team)
    created = c.post("/standings", json=_row())
    assert created.status_code == 201, created.text
    row_id = created.json()["id"]
    assert c.patch(f"/standings/{row_id}", json={"won": 9}).status_code == 200
    assert c.delete(f"/standings/{row_id}").status_code == 204


def test_club_admin_writes_league_of_any_club_team(
    club_admin_client: TestClient, db_session: Session, sibling_team: Team
) -> None:
    _manual_league(db_session, "Liga A", sibling_team)
    assert club_admin_client.post("/standings", json=_row()).status_code == 201


@pytest.mark.parametrize("case", ["no_manual_league", "other_team_only", "name_shared_with_league"])
def test_scoped_admin_refused_for_other_leagues(
    case: str, team_admin_client: TestClient, db_session: Session, own_team: Team, other_team: Team
) -> None:
    if case == "other_team_only":
        _manual_league(db_session, "Liga A", other_team)
    if case == "name_shared_with_league":
        _manual_league(db_session, "Liga A", own_team)
        db_session.add(League(ibasketball_id=1, name="Liga A", url="https://x/1", season=2026))
        db_session.commit()
    row_id = _seed_row(db_session)
    assert team_admin_client.post("/standings", json=_row(team_name="New")).status_code == 403
    assert team_admin_client.patch(f"/standings/{row_id}", json={"won": 1}).status_code == 403
    assert team_admin_client.delete(f"/standings/{row_id}").status_code == 403
    db_session.expire_all()
    assert db_session.get(StandingRow, row_id).won == 8


def test_scoped_admin_patch_league_name_needs_both_leagues(
    club_admin_client: TestClient, db_session: Session, own_team: Team, sibling_team: Team, other_team: Team
) -> None:
    _manual_league(db_session, "Mine", own_team)
    _manual_league(db_session, "Mine too", sibling_team)
    _manual_league(db_session, "Foreign", other_team)
    own_id = _seed_row(db_session, league_name="Mine")
    foreign_id = _seed_row(db_session, league_name="Foreign")
    assert club_admin_client.patch(f"/standings/{own_id}", json={"league_name": "Foreign"}).status_code == 403
    assert club_admin_client.patch(f"/standings/{foreign_id}", json={"league_name": "Mine"}).status_code == 403
    db_session.expire_all()
    assert db_session.get(StandingRow, own_id).league_name == "Mine"
    assert db_session.get(StandingRow, foreign_id).league_name == "Foreign"
    assert club_admin_client.patch(f"/standings/{own_id}", json={"league_name": "Mine too"}).status_code == 200


def test_old_season_manual_league_rows_stay_writable(
    team_admin_client: TestClient, db_session: Session, own_team: Team
) -> None:
    _manual_league(db_session, "Liga A", own_team, season=2024)
    db_session.add(League(ibasketball_id=1, name="Current", url="https://x/1", season=2026))
    db_session.commit()
    row_id = _seed_row(db_session)
    assert team_admin_client.patch(f"/standings/{row_id}", json={"won": 9}).status_code == 200


def test_full_admin_writes_name_shared_with_ibasketball(
    admin_client: TestClient, db_session: Session, own_team: Team
) -> None:
    _manual_league(db_session, "Liga A", own_team)
    db_session.add(League(ibasketball_id=1, name="Liga A", url="https://x/1", season=2026))
    db_session.commit()
    assert admin_client.post("/standings", json=_row()).status_code == 201


def test_member_only_grant_cannot_write_standings(
    client: TestClient, db_session: Session, own_team: Team
) -> None:
    _manual_league(db_session, "Liga A", own_team)
    user = AdminUser(username="member", password_hash=hash_password("password123"))
    db_session.add(user)
    db_session.flush()
    db_session.add(Membership(user_id=user.id, team_id=own_team.id, role="member"))
    db_session.commit()
    assert client.post("/auth/login", json={"username": "member", "password": "password123"}).status_code == 200
    assert client.post("/standings", json=_row()).status_code == 403
