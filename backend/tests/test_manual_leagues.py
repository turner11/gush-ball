import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import League, ManualLeague, StandingRow, Team


def _ibasketball_league(db: Session, name: str = "Premier", season: int = 2026) -> None:
    db.add(League(ibasketball_id=1, name=name, url=f"https://ibasketball.co.il/league/{name}/", season=season))
    db.commit()


def _standing(db: Session, league: str, team: str = "T") -> None:
    db.add(StandingRow(league_name=league, team_name=team, rank=1, played=1, won=1, lost=0, points_for=1, points_against=0, points=2))
    db.commit()


def test_create_defaults_to_current_season_and_trims_name(admin_client: TestClient, db_session: Session) -> None:
    _ibasketball_league(db_session, season=2026)
    response = admin_client.post("/manual-leagues", json={"name": "  Friends  "})
    assert response.status_code == 201, response.text
    assert response.json()["name"] == "Friends"
    assert response.json()["season"] == 2026
    listed = admin_client.get("/manual-leagues").json()
    assert listed["current_season"] == 2026
    assert [row["name"] for row in listed["leagues"]] == ["Friends"]


def test_create_without_season_is_422_when_no_leagues_loaded(admin_client: TestClient) -> None:
    assert admin_client.post("/manual-leagues", json={"name": "A"}).status_code == 422
    assert admin_client.post("/manual-leagues", json={"name": "A", "season": 2026}).status_code == 201


@pytest.mark.parametrize("via", ["create", "rename"])
@pytest.mark.parametrize("taken_by", ["ibasketball", "manual"])
def test_name_taken_by_ibasketball_or_manual_league_is_409(
    admin_client: TestClient, db_session: Session, via: str, taken_by: str
) -> None:
    _ibasketball_league(db_session, name="Taken")
    if taken_by == "manual":
        db_session.add(ManualLeague(name="Taken2", season=2026))
        db_session.commit()
    name = "Taken" if taken_by == "ibasketball" else "Taken2"
    if via == "create":
        response = admin_client.post("/manual-leagues", json={"name": name, "season": 2026})
    else:
        mine = admin_client.post("/manual-leagues", json={"name": "Mine", "season": 2026}).json()
        response = admin_client.patch(f"/manual-leagues/{mine['id']}", json={"name": name})
    assert response.status_code == 409
    assert name in response.json()["detail"]


def test_rename_moves_standing_rows_and_leaves_other_leagues(admin_client: TestClient, db_session: Session) -> None:
    mine = admin_client.post("/manual-leagues", json={"name": "Old", "season": 2026}).json()
    _standing(db_session, "Old")
    _standing(db_session, "Elsewhere")
    assert admin_client.patch(f"/manual-leagues/{mine['id']}", json={"name": "New"}).status_code == 200
    names = sorted(db_session.scalars(select(StandingRow.league_name)))
    assert names == ["Elsewhere", "New"]


def test_rename_onto_existing_standings_table_is_409(admin_client: TestClient, db_session: Session) -> None:
    mine = admin_client.post("/manual-leagues", json={"name": "Old", "season": 2026}).json()
    _standing(db_session, "Old")
    _standing(db_session, "Busy")
    assert admin_client.patch(f"/manual-leagues/{mine['id']}", json={"name": "Busy"}).status_code == 409
    assert admin_client.get("/manual-leagues").json()["leagues"][0]["name"] == "Old"
    assert sorted(r.league_name for r in db_session.query(StandingRow)) == ["Busy", "Old"]


def test_create_over_scraped_standings_is_409_but_hand_typed_rows_are_adopted(admin_client: TestClient, db_session: Session) -> None:
    _standing(db_session, "Typed")
    db_session.add(StandingRow(league_name="Scraped", team_name="T", rank=1, played=1, won=1, lost=0, points_for=1, points_against=0, points=2, source_url="https://ibasketball.co.il/x"))
    db_session.commit()
    assert admin_client.post("/manual-leagues", json={"name": "Scraped", "season": 2026}).status_code == 409
    assert admin_client.post("/manual-leagues", json={"name": "Typed", "season": 2026}).status_code == 201


def test_season_edit_keeps_name_even_if_ibasketball_took_it(admin_client: TestClient, db_session: Session) -> None:
    mine = admin_client.post("/manual-leagues", json={"name": "Same", "season": 2025}).json()
    _ibasketball_league(db_session, name="Same")
    response = admin_client.patch(f"/manual-leagues/{mine['id']}", json={"name": "Same", "season": 2026})
    assert response.status_code == 200
    assert response.json()["season"] == 2026


def test_delete_refused_while_attached_names_teams(admin_client: TestClient, db_session: Session, own_team: Team) -> None:
    mine = admin_client.post("/manual-leagues", json={"name": "L", "season": 2026}).json()
    own_team.manual_league_id = mine["id"]
    db_session.commit()
    response = admin_client.delete(f"/manual-leagues/{mine['id']}")
    assert response.status_code == 409
    assert own_team.name in response.json()["detail"]
    own_team.manual_league_id = None
    db_session.commit()
    assert admin_client.delete(f"/manual-leagues/{mine['id']}").status_code == 204


def test_unknown_id_is_404_naming_it(admin_client: TestClient) -> None:
    response = admin_client.patch("/manual-leagues/999", json={"name": "X"})
    assert response.status_code == 404
    assert "999" in response.json()["detail"]
    assert admin_client.delete("/manual-leagues/999").status_code == 404


def test_club_admin_can_create_rename_delete(club_admin_client: TestClient) -> None:
    made = club_admin_client.post("/manual-leagues", json={"name": "A", "season": 2026})
    assert made.status_code == 201
    league_id = made.json()["id"]
    assert club_admin_client.patch(f"/manual-leagues/{league_id}", json={"name": "B"}).status_code == 200
    assert club_admin_client.delete(f"/manual-leagues/{league_id}").status_code == 204


def test_team_admin_lists_but_cannot_write(team_admin_client: TestClient) -> None:
    assert team_admin_client.get("/manual-leagues").status_code == 200
    assert team_admin_client.post("/manual-leagues", json={"name": "A", "season": 2026}).status_code == 403
    assert team_admin_client.patch("/manual-leagues/1", json={"name": "A"}).status_code == 403
    assert team_admin_client.delete("/manual-leagues/1").status_code == 403


def test_anonymous_is_401(client: TestClient) -> None:
    assert client.get("/manual-leagues").status_code == 401
