import contextlib
from datetime import UTC, datetime

import cv2
import httpx
import numpy as np
import pytest
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app import scrape_games
from app.config import settings
from app.models import Club, Game, GameStatus, League, Opponent, Player, PlayerImage, Team

OUR_SP_ID = 1542241
OPP_SP_ID = 2001

FUTURE_EVENT = {
    "id": 9001,
    "date": "2026-10-28T21:00:00",
    "status": "future",
    "teams": [OUR_SP_ID, OPP_SP_ID],
    "main_results": [],
    "link": "https://ibasketball.co.il/event/9001/",
}

FINAL_EVENT_AWAY = {
    "id": 9002,
    "date": "2026-09-01T18:00:00",
    "status": "publish",
    "teams": [OPP_SP_ID, OUR_SP_ID],
    "main_results": [80, 75],
    "link": "https://ibasketball.co.il/event/9002/",
}

OPPONENT_DETAIL = {
    "title": {"rendered": "מכבי &#8211; תל אביב"},
    "link": "https://ibasketball.co.il/team/opp/",
    "_embedded": {
        "wp:featuredmedia": [{"source_url": "https://ibasketball.co.il/logo.png"}]
    },
}

OPPONENT_NAME_UNESCAPED = "מכבי – תל אביב"


def _opponent_detail(sp_id: int) -> dict:
    if sp_id == OPP_SP_ID:
        return {**OPPONENT_DETAIL, "id": sp_id}
    return {
        "id": sp_id,
        "title": {"rendered": f"Other {sp_id}"},
        "link": f"https://ibasketball.co.il/team/{sp_id}/",
        "_embedded": {"wp:featuredmedia": [{"source_url": f"https://ibasketball.co.il/{sp_id}.png"}]},
    }


@pytest.fixture(autouse=True)
def _clear_sp_team_cache() -> None:
    scrape_games._sp_team.cache_clear()


class FakeApi:
    """Path-keyed fake for app.scrape_games._get_json. Records calls, no network/sleep."""

    def __init__(
        self, events: list[dict], known_opponents: tuple[int, ...] = (OPP_SP_ID,), team_leagues: tuple[int, ...] = (),
        by_month: dict[int, list[dict]] | None = None,
    ) -> None:
        self.events = events
        self.by_month = {2026: events} if by_month is None else by_month  # 2026 = season of test Leagues
        self.team_leagues = team_leagues
        self.known_opponents = known_opponents
        self.calls: list[tuple[str, dict]] = []

    def __call__(self, path: str, **params: object) -> object:
        self.calls.append((path, params))
        if path == "/sportspress/v2/teams" and "include" in params:
            ids = [int(i) for i in str(params["include"]).split(",")]
            return [_opponent_detail(i) for i in ids if i in self.known_opponents]
        if path == "/sportspress/v2/teams":
            return [{"id": OUR_SP_ID, "leagues": list(self.team_leagues)}]
        if path == "/sportspress/v2/events" and "month" in params:
            return self.by_month.get(params["month"], [])
        if path == "/sportspress/v2/events":
            return self.events
        raise AssertionError(f"unexpected path {path}")

ADDRESS_HTML = (
    '<div class="data-venue"><span>אולם:</span>'
    '<a href="https://ibasketball.co.il/venue/2087/">בי"ס זבוטינסקי, הרקפת 44, בית שמש</a></div>'
    '<div class="data-address"><span>כתובת:</span>הצבר 19/14 ראשון לציון, ראשון לציון, 0</div>'
)
CLUB_URL = "https://ibasketball.co.il/club/3901-2/"
CLUB_NAME = "אליצור גוש עציון"
CLUB_HTML = f'<div class="data-club"><span>אגודה:</span><a href="{CLUB_URL}">{CLUB_NAME}</a></div>'
ADDRESS = 'בי"ס זבוטינסקי, הרקפת 44, בית שמש'


@pytest.fixture(autouse=True)
def page_calls(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Stub the team-page fetch (no network); records the URLs requested."""
    calls: list[str] = []

    def fake(url: str) -> str:
        calls.append(url)
        return ADDRESS_HTML + CLUB_HTML

    monkeypatch.setattr(scrape_games, "_get_page", fake)
    return calls


def test_sync_fetches_all_opponents_in_one_request(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    other_event = {**FUTURE_EVENT, "id": 9003, "teams": [OUR_SP_ID, 2002]}
    fake = FakeApi([FUTURE_EVENT, FINAL_EVENT_AWAY, other_event], known_opponents=(OPP_SP_ID, 2002))
    monkeypatch.setattr(scrape_games, "_get_json", fake)

    scrape_games.sync_team_games(db_session, team)

    batches = [c for c in fake.calls if "include" in c[1]]
    assert len(batches) == 1
    assert batches[0][0] == "/sportspress/v2/teams"
    opponents = {o.name: o.logo_url for o in db_session.query(Opponent)}
    assert opponents == {
        OPPONENT_NAME_UNESCAPED: "https://ibasketball.co.il/logo.png",
        "Other 2002": "https://ibasketball.co.il/2002.png",
    }


def test_sync_fails_loud_when_opponent_missing_from_batch(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([FUTURE_EVENT], known_opponents=()))

    with pytest.raises(ValueError, match=str(OPP_SP_ID)):
        scrape_games.sync_team_games(db_session, team)


def test_sp_team_lookup_is_fetched_once_per_team_url(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    _fake_roster(monkeypatch, "")
    fake = FakeApi([])
    monkeypatch.setattr(scrape_games, "_get_json", fake)

    scrape_games.sync_team_games(db_session, team)
    scrape_games.sync_team_players(db_session, team)

    lookups = [c for c in fake.calls if c[0] == "/sportspress/v2/teams" and "include" not in c[1]]
    assert len(lookups) == 1


def _make_team(db_session: Session) -> Team:
    team = Team(
        name="Gush Ball A",
        slug="gush-ball-a",
        ibasketball_team_url="https://ibasketball.co.il/team/12345-%d7%a7%d7%91%d7%95%d7%a6%d7%94/",
    )
    db_session.add(team)
    db_session.commit()
    db_session.refresh(team)
    return team


def test_sync_publishes_new_scraped_games_by_default(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    fake = FakeApi([FUTURE_EVENT, FINAL_EVENT_AWAY])
    monkeypatch.setattr(scrape_games, "_get_json", fake)

    count = scrape_games.sync_team_games(db_session, team)

    assert count == 2
    games = db_session.query(Game).order_by(Game.source_event_id).all()
    assert [g.source_event_id for g in games] == [9001, 9002]
    for g in games:
        assert g.is_scraped is True
        assert g.needs_review is False
        assert g.is_manually_overridden is False

    future_game = games[0]
    assert future_game.status == GameStatus.SCHEDULED
    assert future_game.team_score is None
    assert future_game.opponent_score is None
    assert future_game.is_home is True
    assert future_game.scheduled_at == datetime(2026, 10, 28, 21, 0)


def test_sync_maps_final_score_to_our_side(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    fake = FakeApi([FINAL_EVENT_AWAY])
    monkeypatch.setattr(scrape_games, "_get_json", fake)

    scrape_games.sync_team_games(db_session, team)

    game = db_session.query(Game).filter_by(source_event_id=9002).one()
    assert game.status == GameStatus.FINAL
    assert game.team_score == 75
    assert game.opponent_score == 80
    assert game.is_home is False


def test_sync_treats_future_status_event_with_results_as_final(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    monkeypatch.setattr(
        scrape_games, "_get_json", FakeApi([{**FUTURE_EVENT, "main_results": [52, 83]}])
    )

    scrape_games.sync_team_games(db_session, team)

    game = db_session.query(Game).filter_by(source_event_id=9001).one()
    assert game.status == GameStatus.FINAL
    assert game.team_score == 52
    assert game.opponent_score == 83


def test_sync_coerces_string_results_to_int(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    event = {**FUTURE_EVENT, "status": "publish", "main_results": ["90", "88"]}
    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([event]))

    scrape_games.sync_team_games(db_session, team)

    game = db_session.query(Game).filter_by(source_event_id=9001).one()
    assert (game.team_score, game.opponent_score) == (90, 88)


def test_sync_bad_score_error_names_event(db_session: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    team = _make_team(db_session)
    event = {**FUTURE_EVENT, "status": "publish", "main_results": ["W", "88"]}
    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([event]))

    with pytest.raises(ValueError, match="event 9001"):
        scrape_games.sync_team_games(db_session, team)


def test_sync_sets_opponent_name_logo_and_source_url(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    existing_opponent = Opponent(
        name=OPPONENT_NAME_UNESCAPED, logo_url="https://existing.example/logo.png"
    )
    db_session.add(existing_opponent)
    db_session.commit()

    fake = FakeApi([FINAL_EVENT_AWAY])
    monkeypatch.setattr(scrape_games, "_get_json", fake)

    scrape_games.sync_team_games(db_session, team)

    game = db_session.query(Game).filter_by(source_event_id=9002).one()
    assert game.opponent.name == OPPONENT_NAME_UNESCAPED
    assert game.opponent.id == existing_opponent.id
    # Admin-set logo is never clobbered.
    assert game.opponent.logo_url == "https://existing.example/logo.png"
    assert game.opponent.source_url == "https://ibasketball.co.il/team/opp/"


def test_sync_sets_opponent_address_from_team_page(
    db_session: Session, monkeypatch: pytest.MonkeyPatch, page_calls: list[str]
) -> None:
    team = _make_team(db_session)
    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([FINAL_EVENT_AWAY]))

    scrape_games.sync_team_games(db_session, team)

    assert db_session.query(Opponent).one().address == ADDRESS
    assert OPPONENT_DETAIL["link"] in page_calls


def test_sync_fills_own_team_home_court_address(
    db_session: Session, monkeypatch: pytest.MonkeyPatch, page_calls: list[str]
) -> None:
    team = _make_team(db_session)
    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([]))

    scrape_games.sync_team_games(db_session, team)

    assert team.home_court_address == ADDRESS
    assert page_calls == [team.ibasketball_team_url]


def test_sync_never_overwrites_admin_home_court_address(
    db_session: Session, monkeypatch: pytest.MonkeyPatch, page_calls: list[str]
) -> None:
    team = _make_team(db_session)
    team.home_court_address = "Admin Hall"
    team.club = "Gush"
    db_session.add(Club(name="Gush", ibasketball_url=CLUB_URL))
    db_session.commit()
    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([]))

    scrape_games.sync_team_games(db_session, team)

    assert team.home_court_address == "Admin Hall"
    assert page_calls == []


@pytest.mark.parametrize(
    ("failure", "stored"),
    [
        ("<p>no address</p>", ""),
        # Empty venue (seen live on team 13673): never fall back to the club address.
        (
            (
                '<div class="data-venue"><span>אולם:</span></div>'
                '<div class="data-address"><span>כתובת:</span> , , 0</div>'
            ),
            "",
        ),
        (httpx.ConnectError("boom"), None),
    ],
)
def test_sync_address_missing_or_fetch_error_still_syncs_games(
    db_session: Session, monkeypatch: pytest.MonkeyPatch, failure: object, stored: str | None
) -> None:
    team = _make_team(db_session)
    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([FUTURE_EVENT]))

    def fake(url: str) -> str:
        if isinstance(failure, Exception):
            raise failure
        return failure

    monkeypatch.setattr(scrape_games, "_get_page", fake)

    assert scrape_games.sync_team_games(db_session, team) == 1
    assert db_session.query(Opponent).one().address == stored
    assert team.home_court_address == stored
    assert team.club is None


def test_sync_assigns_scraped_club_to_clubless_team(db_session: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    team = _make_team(db_session)
    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([]))

    scrape_games.sync_team_games(db_session, team)

    club = db_session.query(Club).one()
    assert (club.name, club.ibasketball_url, team.club) == (CLUB_NAME, CLUB_URL, CLUB_NAME)


def test_sync_fills_url_of_existing_club_keeps_admin_name(db_session: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    team = _make_team(db_session)
    team.club = "Gush"
    db_session.add(Club(name="Gush"))
    db_session.commit()
    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([]))

    scrape_games.sync_team_games(db_session, team)

    club = db_session.query(Club).one()
    assert (club.name, club.ibasketball_url, team.club) == ("Gush", CLUB_URL, "Gush")


def test_sync_reuses_club_by_url(db_session: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    first = _make_team(db_session)
    second = Team(name="B", slug="b", ibasketball_team_url="https://ibasketball.co.il/team/2-b/")
    db_session.add(second)
    db_session.commit()
    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([]))

    scrape_games.sync_team_games(db_session, first)
    scrape_games.sync_team_games(db_session, second)

    assert db_session.query(Club).count() == 1
    assert second.club == first.club == CLUB_NAME


def test_sync_never_repoints_team_or_steals_url(db_session: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    team = _make_team(db_session)
    team.club = "Gush"
    db_session.add_all([Club(name="Gush"), Club(name="Other", ibasketball_url=CLUB_URL)])
    db_session.commit()
    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([]))

    scrape_games.sync_team_games(db_session, team)

    gush = db_session.query(Club).filter_by(name="Gush").one()
    assert (gush.ibasketball_url, team.club) == (None, "Gush")


@pytest.mark.parametrize("known", [ADDRESS, ""])
def test_sync_does_not_refetch_opponent_with_known_address(
    db_session: Session, monkeypatch: pytest.MonkeyPatch, page_calls: list[str], known: str
) -> None:
    team = _make_team(db_session)
    team.home_court_address = known
    team.club = "Gush"
    db_session.add(Club(name="Gush", ibasketball_url=CLUB_URL))
    db_session.add(
        Opponent(name=OPPONENT_NAME_UNESCAPED, source_url=OPPONENT_DETAIL["link"], address=known)
    )
    db_session.commit()
    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([FUTURE_EVENT]))

    scrape_games.sync_team_games(db_session, team)

    assert page_calls == []


def test_resync_updates_score_without_duplicating_or_republishing(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    fake = FakeApi([FUTURE_EVENT])
    monkeypatch.setattr(scrape_games, "_get_json", fake)
    scrape_games.sync_team_games(db_session, team)

    game = db_session.query(Game).filter_by(source_event_id=9001).one()
    game.needs_review = False
    db_session.commit()

    played_event = {**FUTURE_EVENT, "status": "publish", "main_results": [90, 88]}
    fake.events = [played_event]

    scrape_games.sync_team_games(db_session, team)

    games = db_session.query(Game).filter_by(source_event_id=9001).all()
    assert len(games) == 1
    game = games[0]
    assert game.status == GameStatus.FINAL
    assert game.team_score == 90
    assert game.opponent_score == 88
    assert game.needs_review is False


def test_resync_skips_manually_overridden_game(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    fake = FakeApi([FUTURE_EVENT])
    monkeypatch.setattr(scrape_games, "_get_json", fake)
    scrape_games.sync_team_games(db_session, team, auto_accept=False)

    game = db_session.query(Game).filter_by(source_event_id=9001).one()
    game.is_manually_overridden = game.score_overridden = True
    game.team_score = 12
    game.status = GameStatus.FINAL
    db_session.commit()

    played_event = {**FUTURE_EVENT, "status": "publish", "main_results": [90, 88]}
    fake.events = [played_event]

    scrape_games.sync_team_games(db_session, team)

    db_session.refresh(game)
    assert game.team_score == 12
    assert game.status == GameStatus.FINAL
    assert game.scrape_suggestion == {"team_score": 90, "opponent_score": 88}
    assert game.scrape_suggestion_dismissed is False


def _overridden_then_feed(db_session: Session, monkeypatch: pytest.MonkeyPatch, feed: dict, **edits) -> Game:
    team = _make_team(db_session)
    fake = FakeApi([FUTURE_EVENT])
    monkeypatch.setattr(scrape_games, "_get_json", fake)
    scrape_games.sync_team_games(db_session, team, auto_accept=False)
    game = db_session.query(Game).filter_by(source_event_id=9001).one()
    game.is_manually_overridden = True
    for key, value in edits.items():
        setattr(game, key, value)
    db_session.commit()
    fake.events = [{**FUTURE_EVENT, "status": "publish", "main_results": [90, 88], **feed}]
    scrape_games.sync_team_games(db_session, team)
    db_session.refresh(game)
    return game


def test_resync_applies_date_and_score_to_overridden_game_with_neither_edited(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    game = _overridden_then_feed(db_session, monkeypatch, {"date": "2026-11-05T19:00:00"})

    assert game.scheduled_at == datetime(2026, 11, 5, 19, 0)
    assert (game.status, game.team_score, game.opponent_score) == (GameStatus.FINAL, 90, 88)
    assert game.scrape_suggestion is None
    assert game.is_manually_overridden is True


def test_resync_keeps_admin_date_but_applies_score(db_session: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    admin_date = datetime(2026, 11, 2, 20, 0)
    game = _overridden_then_feed(
        db_session, monkeypatch, {"date": "2026-11-05T19:00:00"}, scheduled_at_overridden=True, scheduled_at=admin_date
    )

    assert game.scheduled_at == admin_date
    assert (game.status, game.team_score, game.opponent_score) == (GameStatus.FINAL, 90, 88)
    assert list(game.scrape_suggestion) == ["scheduled_at"]


def test_resync_keeps_admin_score_but_applies_date(db_session: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    game = _overridden_then_feed(
        db_session,
        monkeypatch,
        {"date": "2026-11-05T19:00:00"},
        score_overridden=True,
        team_score=12,
        status=GameStatus.FINAL,
    )

    assert game.scheduled_at == datetime(2026, 11, 5, 19, 0)
    assert game.team_score == 12
    assert game.scrape_suggestion == {"team_score": 90, "opponent_score": 88}


def _sync_then_reissue(db_session: Session, monkeypatch: pytest.MonkeyPatch, reissued: dict, **edits) -> tuple[Team, Game]:
    team = _make_team(db_session)
    fake = FakeApi([FUTURE_EVENT])
    monkeypatch.setattr(scrape_games, "_get_json", fake)
    scrape_games.sync_team_games(db_session, team)
    game = db_session.query(Game).filter_by(source_event_id=9001).one()
    game.needs_review = False
    for key, value in edits.items():
        setattr(game, key, value)
    db_session.commit()
    fake.events = [reissued]
    scrape_games.sync_team_games(db_session, team)
    db_session.refresh(game)
    return team, game


def test_resync_rekeys_game_when_source_reissues_event_id(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team, game = _sync_then_reissue(
        db_session, monkeypatch, {**FUTURE_EVENT, "id": 9101}, stats_url="https://example.com/sheet"
    )

    games = db_session.query(Game).filter_by(team_id=team.id).all()
    assert [g.id for g in games] == [game.id]
    assert game.source_event_id == 9101
    assert game.stats_url == "https://example.com/sheet"


def test_resync_rekeyed_overridden_game_keeps_admin_values_and_suggests(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    reissued = {**FUTURE_EVENT, "id": 9101, "status": "publish", "main_results": [90, 88]}
    team, game = _sync_then_reissue(
        db_session,
        monkeypatch,
        reissued,
        is_manually_overridden=True,
        score_overridden=True,
        team_score=12,
        status=GameStatus.FINAL,
    )

    assert db_session.query(Game).filter_by(team_id=team.id).count() == 1
    assert game.source_event_id == 9101
    assert game.team_score == 12
    assert game.scrape_suggestion == {"team_score": 90, "opponent_score": 88}


def test_resync_does_not_adopt_orphan_from_another_day(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team, game = _sync_then_reissue(
        db_session, monkeypatch, {**FUTURE_EVENT, "id": 9101, "date": "2026-11-28T21:00:00"}
    )

    assert db_session.query(Game).filter_by(team_id=team.id).count() == 2
    assert game.source_event_id == 9001


def test_sync_derby_gives_each_club_team_its_own_game(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team_a = _make_team(db_session)
    team_b = Team(name="Gush Ball B", slug="gush-ball-b")
    opp = Opponent(name="Opp")
    db_session.add_all([team_b, opp])
    db_session.commit()
    game = Game(
        team_id=team_b.id, opponent_id=opp.id, is_home=True,
        scheduled_at=datetime(2026, 10, 28, tzinfo=UTC), status=GameStatus.SCHEDULED,
        source_event_id=9001,
    )
    db_session.add(game)
    db_session.commit()
    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([FUTURE_EVENT]))

    scrape_games.sync_team_games(db_session, team_a)

    db_session.refresh(game)
    assert game.team_id == team_b.id
    assert game.opponent_id == opp.id
    assert db_session.query(Game).filter_by(team_id=team_a.id, source_event_id=9001).count() == 1
    assert db_session.query(Game).count() == 2


def test_resync_overridden_game_without_changes_clears_suggestion(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    fake = FakeApi([FUTURE_EVENT])
    monkeypatch.setattr(scrape_games, "_get_json", fake)
    scrape_games.sync_team_games(db_session, team)

    game = db_session.query(Game).filter_by(source_event_id=9001).one()
    game.is_manually_overridden = True
    game.scrape_suggestion = {"team_score": 1}
    db_session.commit()

    # Re-scrape the exact same event: nothing differs from the overridden game's
    # values (still SCHEDULED/None/None), so the stale suggestion should clear.
    scrape_games.sync_team_games(db_session, team)

    db_session.refresh(game)
    assert game.scrape_suggestion is None
    assert game.scrape_suggestion_dismissed is False


def test_resync_keeps_dismissed_suggestion_until_source_changes(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    fake = FakeApi([FUTURE_EVENT])
    monkeypatch.setattr(scrape_games, "_get_json", fake)
    scrape_games.sync_team_games(db_session, team)

    game = db_session.query(Game).filter_by(source_event_id=9001).one()
    game.is_manually_overridden = game.score_overridden = True
    game.team_score = 12
    game.status = GameStatus.FINAL
    game.scrape_suggestion = {"team_score": 90, "opponent_score": 88}
    game.scrape_suggestion_dismissed = True
    db_session.commit()

    played_event = {**FUTURE_EVENT, "status": "publish", "main_results": [90, 88]}
    fake.events = [played_event]

    # Same diff as before: dismissed stays put.
    scrape_games.sync_team_games(db_session, team)
    db_session.refresh(game)
    assert game.scrape_suggestion == {"team_score": 90, "opponent_score": 88}
    assert game.scrape_suggestion_dismissed is True

    # Source changes again: new diff resets dismissed.
    different_event = {**FUTURE_EVENT, "status": "publish", "main_results": [95, 88]}
    fake.events = [different_event]
    scrape_games.sync_team_games(db_session, team)
    db_session.refresh(game)
    assert game.scrape_suggestion == {"team_score": 95, "opponent_score": 88}
    assert game.scrape_suggestion_dismissed is False


def _two_teams(db_session: Session) -> None:
    for slug in ("bad", "good"):
        db_session.add(
            Team(name=slug, slug=slug, ibasketball_team_url=f"https://ibasketball.co.il/team/1-{slug}/")
        )
    db_session.commit()


def _fail_for_bad(monkeypatch: pytest.MonkeyPatch, db_session: Session, fail) -> None:
    real = scrape_games.sync_team_games

    def fake(db: Session, team: Team, auto_accept: bool = True) -> int:
        if team.slug == "bad":
            return fail(db)
        return real(db, team, auto_accept)

    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([FUTURE_EVENT]))
    monkeypatch.setattr(scrape_games, "sync_team_games", fake)


def _raise_value_error(db: Session) -> int:
    raise ValueError("boom")


def test_sync_all_games_continues_after_one_team_fails(
    db_session: Session, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    _two_teams(db_session)
    _fail_for_bad(monkeypatch, db_session, _raise_value_error)
    errors: list[str] = []

    assert scrape_games.sync_all_games(db_session, errors) == 1

    assert db_session.query(Game).count() == 1
    assert "'bad'" in caplog.text
    assert errors == ["games bad: boom"]


def test_sync_without_auto_accept_creates_pending_games(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([FUTURE_EVENT, FINAL_EVENT_AWAY]))

    scrape_games.sync_team_games(db_session, team, auto_accept=False)

    games = db_session.query(Game).all()
    assert len(games) == 2
    assert all(g.needs_review is True for g in games)


def test_sync_auto_accept_publishes_new_games(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([FUTURE_EVENT, FINAL_EVENT_AWAY]))

    scrape_games.sync_team_games(db_session, team, auto_accept=True)

    games = db_session.query(Game).all()
    assert len(games) == 2
    assert all(g.needs_review is False and g.is_scraped is True for g in games)


def test_sync_auto_accept_publishes_previously_pending_game(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([FUTURE_EVENT]))
    scrape_games.sync_team_games(db_session, team, auto_accept=False)
    assert db_session.query(Game).one().needs_review is True

    scrape_games.sync_team_games(db_session, team, auto_accept=True)

    db_session.expire_all()
    assert db_session.query(Game).one().needs_review is False


def test_sync_auto_accept_never_applies_suggestion_to_overridden_game(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    fake = FakeApi([FUTURE_EVENT])
    monkeypatch.setattr(scrape_games, "_get_json", fake)
    scrape_games.sync_team_games(db_session, team, auto_accept=False)

    game = db_session.query(Game).filter_by(source_event_id=9001).one()
    game.is_manually_overridden = game.score_overridden = True
    game.team_score = 12
    game.status = GameStatus.FINAL
    db_session.commit()

    fake.events = [{**FUTURE_EVENT, "status": "publish", "main_results": [90, 88]}]
    scrape_games.sync_team_games(db_session, team, auto_accept=True)

    db_session.refresh(game)
    assert game.team_score == 12
    assert game.is_manually_overridden is True
    assert game.scrape_suggestion == {"team_score": 90, "opponent_score": 88}
    assert game.needs_review is True


def test_sync_all_games_filters_by_team_ids(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    _two_teams(db_session)
    _fail_for_bad(monkeypatch, db_session, _raise_value_error)
    good = db_session.query(Team).filter_by(slug="good").one()
    errors: list[str] = []

    assert scrape_games.sync_all_games(db_session, errors, team_ids=[good.id]) == 1

    assert errors == []


def test_sync_all_games_reports_when_no_team_has_url(db_session: Session) -> None:
    errors: list[str] = []

    assert scrape_games.sync_all_games(db_session, errors) == 0

    assert errors == ["games: no team has an ibasketball_team_url set"]


def test_sync_all_games_rolls_back_after_db_failure_so_next_team_still_syncs(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    _two_teams(db_session)

    def db_failure(db: Session) -> int:
        db.add(Game(team_id=None, is_home=True, status=GameStatus.SCHEDULED))  # violates NOT NULL
        db.commit()
        return 1

    _fail_for_bad(monkeypatch, db_session, db_failure)

    assert scrape_games.sync_all_games(db_session) == 1
    assert db_session.query(Game).count() == 1


def test_sync_all_games_records_failure_on_team(db_session: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    _two_teams(db_session)
    _fail_for_bad(monkeypatch, db_session, _raise_value_error)

    scrape_games.sync_all_games(db_session)

    bad, good = (db_session.query(Team).filter_by(slug=s).one() for s in ("bad", "good"))
    assert bad.sync_error == "games: boom"
    assert bad.sync_error_at is not None
    assert good.sync_error is None


def test_record_sync_failure_truncates_long_message(db_session: Session) -> None:
    team = _make_team(db_session)

    scrape_games.record_sync_failure(db_session, team.id, "x" * 5000)

    assert len(db_session.query(Team).one().sync_error) == 500


def test_sync_all_players_records_failure_on_team(db_session: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    _two_teams(db_session)
    synced: list[str] = []

    def fake(db: Session, team: Team) -> int:
        if team.slug == "bad":
            raise ValueError("boom")
        synced.append(team.slug)
        return 1

    monkeypatch.setattr(scrape_games, "sync_team_players", fake)
    errors: list[str] = []

    scrape_games.sync_all_players(db_session, errors)

    assert db_session.query(Team).filter_by(slug="bad").one().sync_error == "players: boom"
    assert synced == ["good"]
    assert errors == ["players bad: boom"]


def test_successful_sync_keeps_undismissed_failure(db_session: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    team = _make_team(db_session)
    team.sync_error = "games: old"
    db_session.commit()
    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([FUTURE_EVENT]))

    scrape_games.sync_all_games(db_session)

    assert db_session.query(Team).one().sync_error == "games: old"


ROSTER_HTML = (
    '<a class="player data-item male" href="/p/1"><img src="a.jpg"/>איתי ורולקר<br />'
    '<span></span><span>01-02-2000</span></a>'
    '<a class="player data-item male" href="/p/2"><img src="b.jpg"/>רן &#8211; לוי<br />'
    '<span></span><span>03-04-2001</span></a>'
)


def _fake_roster(monkeypatch: pytest.MonkeyPatch, html_text: str) -> list[dict]:
    calls: list[dict] = []

    def fake(**params: object) -> str:
        calls.append(params)
        return html_text

    monkeypatch.setattr(scrape_games, "_get_html", fake)
    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([]))
    monkeypatch.setattr(scrape_games, "_get_image", lambda url: b"x")
    return calls


def test_sync_team_players_creates_players_from_roster_tab(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    _fake_roster(monkeypatch, ROSTER_HTML)

    assert scrape_games.sync_team_players(db_session, team) == 2

    players = db_session.query(Player).all()
    assert {(p.name, p.team_id, p.jersey_number) for p in players} == {
        ("איתי ורולקר", team.id, None),
        ("רן – לוי", team.id, None),
    }
    assert {p.source_url for p in players} == {"/p/1", "/p/2"}


def test_sync_team_players_requests_team_roster_template(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    calls = _fake_roster(monkeypatch, "")

    scrape_games.sync_team_players(db_session, team)

    assert calls == [{"action": "ibba", "template": "players", "id": OUR_SP_ID, "type": "sp_team"}]


def test_sync_team_players_is_idempotent_and_keeps_admin_edits(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    db_session.add(Player(team_id=team.id, name="איתי ורולקר", jersey_number=10))
    db_session.commit()
    _fake_roster(monkeypatch, ROSTER_HTML)

    assert scrape_games.sync_team_players(db_session, team) == 1
    assert scrape_games.sync_team_players(db_session, team) == 0

    players = {p.name: p.jersey_number for p in db_session.query(Player).all()}
    assert players == {"איתי ורולקר": 10, "רן – לוי": None}
    adopted = db_session.query(Player).filter_by(jersey_number=10).one()
    assert adopted.source_url == "/p/1"


def test_sync_team_players_does_not_reimport_renamed_player(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    _fake_roster(monkeypatch, ROSTER_HTML)
    scrape_games.sync_team_players(db_session, team)
    db_session.query(Player).filter_by(source_url="/p/1").one().name = "Renamed"
    db_session.commit()

    assert scrape_games.sync_team_players(db_session, team) == 0

    assert db_session.query(Player).count() == 2
    assert db_session.query(Player).filter_by(source_url="/p/1").one().name == "Renamed"


def test_sync_team_players_does_not_adopt_same_name_coach(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    db_session.add(Player(team_id=team.id, name="איתי ורולקר", is_coach=True))
    db_session.commit()
    _fake_roster(monkeypatch, ROSTER_HTML)

    scrape_games.sync_team_players(db_session, team)

    coach = db_session.query(Player).filter_by(is_coach=True).one()
    assert coach.source_url is None
    assert db_session.query(Player).filter_by(name="איתי ורולקר", is_coach=False, source_url="/p/1").count() == 1


def test_sync_team_players_rekeys_player_whose_href_changed(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    db_session.add(Player(team_id=team.id, name="איתי ורולקר", jersey_number=10, source_url="/old/1"))
    db_session.commit()
    _fake_roster(monkeypatch, ROSTER_HTML)

    assert scrape_games.sync_team_players(db_session, team) == 1

    assert db_session.query(Player).count() == 2
    moved = db_session.query(Player).filter_by(jersey_number=10).one()
    assert moved.source_url == "/p/1"


def test_sync_team_players_does_not_reimport_soft_deleted_player(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    _fake_roster(monkeypatch, ROSTER_HTML)
    scrape_games.sync_team_players(db_session, team)
    gone = db_session.query(Player).filter_by(source_url="/p/2").one()
    gone.deleted_at = datetime(2026, 1, 1, tzinfo=UTC)
    db_session.commit()

    assert scrape_games.sync_team_players(db_session, team) == 0

    assert db_session.query(Player).count() == 2
    assert db_session.query(Player).filter_by(source_url="/p/2").one().deleted_at is not None


def test_sync_team_players_moves_href_from_soft_deleted_twin_to_live_player(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    live = Player(team_id=team.id, name="איתי ורולקר", jersey_number=10, source_url="/old/1")
    twin = Player(
        team_id=team.id,
        name="איתי ורולקר",
        source_url="/p/1",
        deleted_at=datetime(2026, 1, 1, tzinfo=UTC),
    )
    db_session.add_all([live, twin])
    db_session.commit()
    _fake_roster(monkeypatch, ROSTER_HTML)

    scrape_games.sync_team_players(db_session, team)

    db_session.refresh(live)
    db_session.refresh(twin)
    assert live.source_url == "/p/1"
    assert twin.source_url is None
    assert twin.deleted_at is not None
    assert db_session.query(Player).count() == 3

    assert scrape_games.sync_team_players(db_session, team) == 0
    db_session.refresh(live)
    assert live.source_url == "/p/1"


def test_sync_team_players_handles_empty_roster(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    _fake_roster(monkeypatch, "")

    assert scrape_games.sync_team_players(db_session, team) == 0
    assert db_session.query(Player).count() == 0


def _images(db: Session) -> dict[str, list[str]]:
    return {p.name: [i.url for i in p.images] for p in db.query(Player).all()}


def test_sync_team_players_saves_scraped_image(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    _fake_roster(monkeypatch, ROSTER_HTML)

    scrape_games.sync_team_players(db_session, team)

    assert _images(db_session) == {
        "איתי ורולקר": ["https://ibasketball.co.il/a.jpg"],
        "רן – לוי": ["https://ibasketball.co.il/b.jpg"],
    }


def test_sync_team_players_ignores_placeholder_and_fills_real_photo_later(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    card = '<a class="player data-item male" href="/p/1"><img src="{}"/>איתי ורולקר<br /><span></span><span></span></a>'
    placeholder = "https://ibasketball.co.il/wp-content/uploads/2020/10/m-player-no-image.jpg"
    _fake_roster(monkeypatch, card.format(placeholder))
    scrape_games.sync_team_players(db_session, team)
    assert _images(db_session) == {"איתי ורולקר": []}

    _fake_roster(monkeypatch, card.format("real.jpg"))
    scrape_games.sync_team_players(db_session, team)

    assert _images(db_session) == {"איתי ורולקר": ["https://ibasketball.co.il/real.jpg"]}


def test_sync_team_players_fills_image_for_existing_player_without_one(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    db_session.add(Player(team_id=team.id, name="איתי ורולקר"))
    db_session.commit()
    _fake_roster(monkeypatch, ROSTER_HTML)

    assert scrape_games.sync_team_players(db_session, team) == 1

    assert _images(db_session)["איתי ורולקר"] == ["https://ibasketball.co.il/a.jpg"]


def test_sync_team_players_never_overrides_admin_image_and_is_idempotent(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    player = Player(team_id=team.id, name="איתי ורולקר")
    player.images.append(PlayerImage(url="https://cdn/admin.png"))
    db_session.add(player)
    db_session.commit()
    _fake_roster(monkeypatch, ROSTER_HTML)

    scrape_games.sync_team_players(db_session, team)
    scrape_games.sync_team_players(db_session, team)

    assert _images(db_session) == {
        "איתי ורולקר": ["https://cdn/admin.png"],
        "רן – לוי": ["https://ibasketball.co.il/b.jpg"],
    }


def test_sync_team_players_card_without_img_creates_player_without_image(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    _fake_roster(monkeypatch, '<a class="player" href="/p/1">איתי<br /></a>')

    assert scrape_games.sync_team_players(db_session, team) == 1
    assert _images(db_session) == {"איתי": []}


def test_focus_centers_face_in_tall_photo() -> None:
    assert scrape_games._focus(800, 1732, (120, 570, 520, 520)) == pytest.approx((50.0, 40.56, 1.0), abs=0.01)


def test_focus_zooms_small_face_capped_and_clamped_to_edges() -> None:
    assert scrape_games._focus(800, 800, (300, 300, 100, 100)) == pytest.approx((40.625, 38.75, 3.0))
    assert scrape_games._focus(800, 1600, (0, 0, 40, 40)) == (0.0, 0.0, 3.0)
    assert scrape_games._focus(1200, 800, (900, 100, 200, 200)) == pytest.approx((100.0, 0.0, 2.0))


def test_face_focus_without_face_defaults_to_top_center() -> None:
    blank = cv2.imencode(".png", np.full((400, 300), 255, np.uint8))[1].tobytes()
    for data in (b"", b"not an image", blank):
        assert scrape_games.face_focus(data) == (50.0, 0.0, 1.0)


def _image_focus(db: Session) -> list[tuple]:
    return [(i.url, i.focus_x, i.focus_y, i.zoom) for i in db.query(PlayerImage).order_by(PlayerImage.url)]


def test_sync_team_players_stores_face_focus_once(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "object_storage_public_url", "https://cdn")
    team = _make_team(db_session)
    player = Player(team_id=team.id, name="איתי ורולקר")
    player.images.append(PlayerImage(url="https://cdn/admin.png"))
    db_session.add(player)
    db_session.commit()
    _fake_roster(monkeypatch, ROSTER_HTML)
    fetched: list[str] = []
    monkeypatch.setattr(scrape_games, "_get_image", lambda url: fetched.append(url) or b"x")
    monkeypatch.setattr(scrape_games, "face_focus", lambda data: (40.0, 30.0, 1.5))

    scrape_games.sync_team_players(db_session, team)

    assert _image_focus(db_session) == [
        ("https://cdn/admin.png", 40.0, 30.0, 1.5),
        ("https://ibasketball.co.il/b.jpg", 40.0, 30.0, 1.5),
    ]
    assert sorted(fetched) == ["https://cdn/admin.png", "https://ibasketball.co.il/b.jpg"]

    scrape_games.sync_team_players(db_session, team)
    assert len(fetched) == 2


def test_sync_team_players_skips_focus_for_image_deleted_mid_sync(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    # set-main (#557) re-inserts earlier photos; a row it removed during the fetch must not fail the sync
    monkeypatch.setattr(settings, "object_storage_public_url", "https://cdn")
    team = _make_team(db_session)
    player = Player(team_id=team.id, name="איתי ורולקר")
    player.images.append(PlayerImage(url="https://cdn/admin.png"))
    db_session.add(player)
    db_session.commit()
    _fake_roster(monkeypatch, ROSTER_HTML)

    def fetch_while_set_main_deletes(url: str) -> bytes:
        db_session.connection().execute(text("DELETE FROM player_images WHERE url = 'https://cdn/admin.png'"))
        return b"x"

    monkeypatch.setattr(scrape_games, "_get_image", fetch_while_set_main_deletes)
    monkeypatch.setattr(scrape_games, "face_focus", lambda data: (40.0, 30.0, 1.5))

    scrape_games.sync_team_players(db_session, team)

    assert _image_focus(db_session) == [("https://ibasketball.co.il/b.jpg", 40.0, 30.0, 1.5)]


def test_sync_team_players_fills_focus_for_off_roster_player_images(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "object_storage_public_url", "https://cdn")
    team = _make_team(db_session)
    live = Player(team_id=team.id, name="משה קולקר")
    live.images.append(PlayerImage(url="https://cdn/off.webp"))
    gone = Player(team_id=team.id, name="נמחק", deleted_at=datetime.now(UTC))
    gone.images.append(PlayerImage(url="https://cdn/gone.webp"))
    db_session.add_all([live, gone])
    db_session.commit()
    _fake_roster(monkeypatch, ROSTER_HTML)
    fetched: list[str] = []
    monkeypatch.setattr(scrape_games, "_get_image", lambda url: fetched.append(url) or b"x")
    monkeypatch.setattr(scrape_games, "face_focus", lambda data: (40.0, 30.0, 1.5))

    scrape_games.sync_team_players(db_session, team)

    focus = {url: (x, y, z) for url, x, y, z in _image_focus(db_session)}
    assert focus["https://cdn/off.webp"] == (40.0, 30.0, 1.5)
    assert focus["https://cdn/gone.webp"] == (None, None, None)
    assert "https://cdn/gone.webp" not in fetched


def test_sync_team_players_fetches_only_trusted_image_hosts(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "object_storage_public_url", "https://cdn")
    team = _make_team(db_session)
    player = Player(team_id=team.id, name="איתי ורולקר")
    bad = [
        "http://169.254.169.254/latest/meta-data/",
        "https://cdn.evil.com/x.png",
        "https://ibasketball.co.il.evil.com/x.jpg",
    ]
    for url in [*bad, "https://cdn/ok.png"]:
        player.images.append(PlayerImage(url=url))
    db_session.add(player)
    db_session.commit()
    _fake_roster(monkeypatch, ROSTER_HTML)
    fetched: list[str] = []
    monkeypatch.setattr(scrape_games, "_get_image", lambda url: fetched.append(url) or b"x")
    monkeypatch.setattr(scrape_games, "face_focus", lambda data: (40.0, 30.0, 1.5))

    scrape_games.sync_team_players(db_session, team)

    assert sorted(fetched) == [
        "https://cdn/ok.png",
        "https://ibasketball.co.il/b.jpg",
    ]
    focus = {url: (x, y, z) for url, x, y, z in _image_focus(db_session)}
    assert all(focus[url] == (None, None, None) for url in bad)


def test_get_image_stops_at_size_cap(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(scrape_games, "CRAWL_DELAY", 0)
    monkeypatch.setattr(scrape_games, "MAX_IMAGE_BYTES", 4)
    body = {"data": b""}

    @contextlib.contextmanager
    def fake_stream(method: str, url: str, **kwargs: object):
        yield httpx.Response(200, content=body["data"], request=httpx.Request(method, url))

    monkeypatch.setattr(scrape_games.httpx, "stream", fake_stream)

    body["data"] = b"1234"
    assert scrape_games._get_image("https://ibasketball.co.il/a.jpg") == b"1234"
    body["data"] = b"12345"
    assert scrape_games._get_image("https://ibasketball.co.il/a.jpg") == b""


def test_sync_team_players_image_fetch_error_keeps_players_and_retries(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    _fake_roster(monkeypatch, ROSTER_HTML)
    calls: list[str] = []

    def boom(url: str) -> bytes:
        calls.append(url)
        raise httpx.ConnectError("x")

    monkeypatch.setattr(scrape_games, "_get_image", boom)

    assert scrape_games.sync_team_players(db_session, team) == 2
    assert [f[1] for f in _image_focus(db_session)] == [None, None]
    assert len(calls) == 2

    scrape_games.sync_team_players(db_session, team)
    assert len(calls) == 4


def test_resync_refreshes_opponent_source_url_to_latest_link(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    opponent = Opponent(
        name=OPPONENT_NAME_UNESCAPED, source_url="https://ibasketball.co.il/team/old-opp/"
    )
    db_session.add(opponent)
    db_session.commit()
    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([FINAL_EVENT_AWAY]))

    scrape_games.sync_team_games(db_session, team)

    db_session.refresh(opponent)
    assert db_session.query(Opponent).count() == 1
    assert opponent.source_url == OPPONENT_DETAIL["link"]


def test_sync_drops_non_http_opponent_link_and_logo(
    db_session: Session, monkeypatch: pytest.MonkeyPatch, page_calls: list[str]
) -> None:
    team = _make_team(db_session)
    monkeypatch.setitem(OPPONENT_DETAIL, "link", "javascript:alert(1)")
    monkeypatch.setitem(OPPONENT_DETAIL, "_embedded", {"wp:featuredmedia": [{"source_url": "javascript:alert(2)"}]})
    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([FINAL_EVENT_AWAY]))

    scrape_games.sync_team_games(db_session, team)

    opponent = db_session.query(Opponent).one()
    assert (opponent.source_url, opponent.logo_url) == (None, None)
    assert "javascript:alert(1)" not in page_calls
    assert db_session.query(Game).filter_by(source_event_id=9002).one()


def test_sync_drops_non_ibasketball_opponent_link(
    db_session: Session, monkeypatch: pytest.MonkeyPatch, page_calls: list[str]
) -> None:
    team = _make_team(db_session)
    monkeypatch.setitem(OPPONENT_DETAIL, "link", "https://evil.example/team/x/")
    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([FINAL_EVENT_AWAY]))

    scrape_games.sync_team_games(db_session, team)

    assert db_session.query(Opponent).one().source_url is None
    assert "https://evil.example/team/x/" not in page_calls
    assert db_session.query(Game).filter_by(source_event_id=9002).one()


def test_sync_ignores_non_http_club_link(db_session: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    team = _make_team(db_session)
    bad_club = CLUB_HTML.replace(CLUB_URL, "javascript:alert(1)")
    monkeypatch.setattr(scrape_games, "_get_page", lambda url: ADDRESS_HTML + bad_club)
    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([]))

    scrape_games.sync_team_games(db_session, team)

    assert db_session.query(Club).count() == 0
    assert team.club is None


OLD_LEAGUE = "https://ibasketball.co.il/league/2025-212/"
NEW_LEAGUE = "https://ibasketball.co.il/league/2026-300/"
NEW_LEAGUE_ID = 120129


def _roll(db_session: Session, monkeypatch: pytest.MonkeyPatch, *, team_leagues=(119715, NEW_LEAGUE_ID),
          league_ids=(NEW_LEAGUE_ID,), **team_fields) -> Team:
    for i in league_ids:
        db_session.add(League(ibasketball_id=i, name="ליגה", url=NEW_LEAGUE if i == NEW_LEAGUE_ID else f"{NEW_LEAGUE}{i}/", season=2026))
    team = _make_team(db_session)
    for key, value in {"ibasketball_league_url": OLD_LEAGUE, **team_fields}.items():
        setattr(team, key, value)
    db_session.commit()
    monkeypatch.setattr(scrape_games, "_get_json", FakeApi([], team_leagues=team_leagues))
    scrape_games.sync_team_games(db_session, team)
    db_session.refresh(team)
    return team


def test_sync_moves_stale_league_url_to_current_season_league(db_session: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    team = _roll(db_session, monkeypatch)
    assert (team.ibasketball_league_url, team.league_url_suggestion) == (NEW_LEAGUE, None)


def test_sync_never_moves_overridden_league_url_and_suggests_instead(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _roll(db_session, monkeypatch, league_url_overridden=True)
    assert (team.ibasketball_league_url, team.league_url_suggestion) == (OLD_LEAGUE, NEW_LEAGUE)


def test_sync_fills_missing_league_url(db_session: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    team = _roll(db_session, monkeypatch, ibasketball_league_url=None)
    assert team.ibasketball_league_url == NEW_LEAGUE


def test_sync_keeps_current_league_url_and_clears_suggestion(db_session: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    team = _roll(
        db_session, monkeypatch, team_leagues=(119715,), ibasketball_league_url=NEW_LEAGUE,
        league_url_overridden=True, league_url_suggestion=OLD_LEAGUE,
    )
    assert (team.ibasketball_league_url, team.league_url_suggestion) == (NEW_LEAGUE, None)


def test_sync_suggests_but_never_refills_a_cleared_league_url(
    admin_client, db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _roll(db_session, monkeypatch, ibasketball_league_url=NEW_LEAGUE)

    admin_client.patch(f"/teams/{team.id}", json={"ibasketball_league_url": None})
    db_session.expire_all()
    scrape_games.sync_team_games(db_session, team)
    db_session.refresh(team)

    assert (team.ibasketball_league_url, team.league_url_suggestion) == (None, NEW_LEAGUE)


@pytest.mark.parametrize(
    "unlink_patches",
    [
        [{"ibasketball_league_url": None, "ibasketball_team_url": None}],
        [{"ibasketball_league_url": None}, {"ibasketball_team_url": None}],
    ],
    ids=["one-save", "two-saves"],
)
def test_sync_fills_league_url_after_team_is_unlinked_and_relinked(
    admin_client, db_session: Session, monkeypatch: pytest.MonkeyPatch, unlink_patches: list[dict]
) -> None:
    team = _roll(db_session, monkeypatch, league_url_overridden=True)
    team_url = team.ibasketball_team_url

    for patch in [*unlink_patches, {"ibasketball_team_url": team_url}]:
        assert admin_client.patch(f"/teams/{team.id}", json=patch).status_code == 200
    db_session.expire_all()
    scrape_games.sync_team_games(db_session, team)
    db_session.refresh(team)

    assert (team.ibasketball_league_url, team.league_url_suggestion) == (NEW_LEAGUE, None)


@pytest.mark.parametrize("league_ids", [(), (NEW_LEAGUE_ID, 120130)], ids=["none-filled", "ambiguous"])
def test_sync_leaves_league_url_when_current_league_is_not_unique(
    db_session: Session, monkeypatch: pytest.MonkeyPatch, league_ids: tuple[int, ...]
) -> None:
    team = _roll(db_session, monkeypatch, team_leagues=(NEW_LEAGUE_ID, 120130), league_ids=league_ids)
    assert (team.ibasketball_league_url, team.league_url_suggestion) == (OLD_LEAGUE, None)


def test_team_page_club_reads_existing_club_never_writes_and_survives_fetch_error(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    class Resp:
        text = CLUB_HTML

        def raise_for_status(self) -> None:
            pass

    monkeypatch.setattr(scrape_games.httpx, "get", lambda url, **kw: Resp())
    team_url = "https://ibasketball.co.il/team/1-x/"
    assert scrape_games.team_page_club(db_session, team_url) is None
    assert db_session.query(Club).count() == 0

    club = Club(name=CLUB_NAME)
    db_session.add(club)
    db_session.commit()
    assert scrape_games.team_page_club(db_session, team_url) == CLUB_NAME
    assert club.ibasketball_url is None

    club.ibasketball_url = "https://ibasketball.co.il/club/other/"
    db_session.commit()
    assert scrape_games.team_page_club(db_session, team_url) is None

    db_session.add(Club(name="Renamed", ibasketball_url=CLUB_URL))
    db_session.commit()
    assert scrape_games.team_page_club(db_session, team_url) == "Renamed"

    def boom(url: str, **kw: object) -> None:
        raise httpx.ConnectError("down")

    monkeypatch.setattr(scrape_games.httpx, "get", boom)
    assert scrape_games.team_page_club(db_session, team_url) is None


@pytest.mark.parametrize(
    "bad",
    [
        "javascript:alert(1)",
        "http://169.254.169.254/latest/meta-data/",
        "https://evil.com/team/1-x/",
        "https://evil.com\\@ibasketball.co.il/team/1-x/",
    ],
)
def test_team_page_club_refuses_non_ibasketball_url(
    db_session: Session, monkeypatch: pytest.MonkeyPatch, bad: str
) -> None:
    def never(url: str, **kw: object) -> None:
        raise AssertionError(f"fetched {url}")

    monkeypatch.setattr(scrape_games.httpx, "get", never)
    assert scrape_games.team_page_club(db_session, bad) is None


# Captured from an ibasketball player page on 2026-10-16; trimmed to div.info, date anonymised.
PLAYER_PAGE_WITH_DOB = (
    '<div class="info"><div class="data-teams">x</div><div class="data-birthdate"><span>תאריך לידה:</span>\n'
    '23-01-2008</div><div class="data-age"><span>גיל:</span>\n18</div></div>'
)
PLAYER_PAGE_NO_DOB = '<div class="info"></div>'


def test_parse_birth_date_empty_div_is_none() -> None:
    assert scrape_games.parse_birth_date('<div class="data-birthdate"></div>') is None
DOB_ROSTER = (
    '<a class="player" href="https://ibasketball.co.il/player/{slug}/">'
    '{name}</a>'
)


def _fake_player_pages(monkeypatch: pytest.MonkeyPatch, pages: dict[str, str | Exception]) -> list[str]:
    calls: list[str] = []

    def fake(url: str) -> str:
        calls.append(url)
        page = pages[url]
        if isinstance(page, Exception):
            raise page
        return page

    monkeypatch.setattr(scrape_games, "_get_page", fake)
    return calls


def _roster_of(*slugs: str) -> str:
    return "".join(DOB_ROSTER.format(slug=s, name=f"שחקן {s}") for s in slugs)


def _url(slug: str) -> str:
    return f"https://ibasketball.co.il/player/{slug}/"


def test_parse_birth_date_reads_real_player_page_markup() -> None:
    from datetime import date

    assert scrape_games.parse_birth_date(PLAYER_PAGE_WITH_DOB) == date(2008, 1, 23)
    assert scrape_games.parse_birth_date(PLAYER_PAGE_NO_DOB) is None


def test_sync_team_players_fills_birth_date_once(db_session: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    from datetime import date

    team = _make_team(db_session)
    _fake_roster(monkeypatch, _roster_of("x-1"))
    calls = _fake_player_pages(monkeypatch, {_url("x-1"): PLAYER_PAGE_WITH_DOB})

    scrape_games.sync_team_players(db_session, team)
    assert db_session.query(Player).one().birth_date == date(2008, 1, 23)
    assert len(calls) == 1

    scrape_games.sync_team_players(db_session, team)
    assert len(calls) == 1


def test_sync_team_players_never_overwrites_existing_birth_date(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    from datetime import date

    team = _make_team(db_session)
    db_session.add(Player(team_id=team.id, name="שחקן x-1", source_url=_url("x-1"), birth_date=date(2001, 2, 3)))
    db_session.commit()
    _fake_roster(monkeypatch, _roster_of("x-1"))
    calls = _fake_player_pages(monkeypatch, {})

    scrape_games.sync_team_players(db_session, team)

    assert calls == []
    assert db_session.query(Player).one().birth_date == date(2001, 2, 3)


def test_sync_team_players_page_without_dob_is_not_refetched(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _make_team(db_session)
    _fake_roster(monkeypatch, _roster_of("x-1"))
    calls = _fake_player_pages(monkeypatch, {_url("x-1"): PLAYER_PAGE_NO_DOB})

    scrape_games.sync_team_players(db_session, team)
    scrape_games.sync_team_players(db_session, team)

    assert db_session.query(Player).one().birth_date is None
    assert len(calls) == 1


def test_sync_team_players_bad_dob_page_is_logged_and_skipped(
    db_session: Session, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    from datetime import date

    team = _make_team(db_session)
    _fake_roster(monkeypatch, _roster_of("a-1", "b-2", "c-3"))
    bad_date = PLAYER_PAGE_WITH_DOB.replace("23-01-2008", "99-99-2008")
    _fake_player_pages(
        monkeypatch,
        {
            _url("a-1"): httpx.ConnectError("boom"),
            _url("b-2"): PLAYER_PAGE_WITH_DOB,
            _url("c-3"): bad_date,
        },
    )

    scrape_games.sync_team_players(db_session, team)

    dobs = {p.source_url: p.birth_date for p in db_session.query(Player)}
    assert dobs == {_url("a-1"): None, _url("b-2"): date(2008, 1, 23), _url("c-3"): None}
    assert _url("a-1") in caplog.text
    assert _url("c-3") in caplog.text


def test_sync_imports_whole_season_scoped_to_current_leagues(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    for league_id in (NEW_LEAGUE_ID, 120130, 555):
        db_session.add(League(ibasketball_id=league_id, name="ליגה", url=f"{NEW_LEAGUE}{league_id}/", season=2026))
    db_session.flush()
    team = _make_team(db_session)
    old_final = {**FINAL_EVENT_AWAY, "date": "2026-10-01T18:00:00"}
    future = {**FUTURE_EVENT, "date": "2027-02-01T21:00:00"}
    fake = FakeApi(
        [], team_leagues=(119715, NEW_LEAGUE_ID, 120130), by_month={2026: [old_final], 2027: [future]}
    )
    monkeypatch.setattr(scrape_games, "_get_json", fake)

    scrape_games.sync_team_games(db_session, team)

    event_params = [c[1] for c in fake.calls if c[0] == "/sportspress/v2/events"]
    assert [p["month"] for p in event_params] == [2026, 2027]
    assert all(p["leagues"] == "120129,120130" and p["teams"] == OUR_SP_ID for p in event_params)
    games = {g.source_event_id: g for g in db_session.query(Game)}
    assert set(games) == {9001, 9002}
    assert games[9002].status == GameStatus.FINAL


def test_sync_without_current_league_falls_back_to_unscoped_feed(
    db_session: Session, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    team = _make_team(db_session)
    fake = FakeApi([FUTURE_EVENT], team_leagues=(119715,))
    monkeypatch.setattr(scrape_games, "_get_json", fake)

    with caplog.at_level("WARNING"):
        scrape_games.sync_team_games(db_session, team)

    event_params = [c[1] for c in fake.calls if c[0] == "/sportspress/v2/events"]
    assert event_params == [{"teams": OUR_SP_ID, "per_page": 100}]
    assert db_session.query(Game).count() == 1
    assert any(r.levelname == "WARNING" and team.slug in r.getMessage() for r in caplog.records)


def _png(img: np.ndarray) -> bytes:
    return cv2.imencode(".png", img)[1].tobytes()


def _decode_webp(data: bytes) -> np.ndarray:
    return cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_UNCHANGED)


def test_avatar_crop_frames_the_focus_window() -> None:
    img = np.full((1600, 800, 3), (0, 0, 255), np.uint8)
    img[300:700, 200:600] = (255, 0, 0)  # focus (50, 25, 2.0): side 400 at x 200, y 300

    out = _decode_webp(scrape_games.avatar_crop(_png(img), (50.0, 25.0, 2.0)))

    assert out.shape == (400, 400, 3)
    assert out.reshape(-1, 3).mean(axis=0)[0] > 240  # all blue (BGR), no red border


def test_avatar_crop_keeps_alpha_and_never_upscales() -> None:
    img = np.full((300, 300, 4), 200, np.uint8)

    out = _decode_webp(scrape_games.avatar_crop(_png(img), (50.0, 0.0, 1.0)))

    assert out.shape == (300, 300, 4)


def test_avatar_crop_rejects_undecodable() -> None:
    assert scrape_games.avatar_crop(b"", (50.0, 0.0, 1.0)) is None
    assert scrape_games.avatar_crop(b"not an image", (50.0, 0.0, 1.0)) is None


def _avatar_setup(db_session: Session, monkeypatch: pytest.MonkeyPatch, crop, upload):
    monkeypatch.setattr(settings, "object_storage_public_url", "https://cdn")
    team = _make_team(db_session)
    player = Player(team_id=team.id, name="איתי ורולקר")
    player.images.append(PlayerImage(url="https://cdn/admin.png"))
    db_session.add(player)
    db_session.commit()
    _fake_roster(monkeypatch, ROSTER_HTML)
    fetched: list[str] = []
    monkeypatch.setattr(scrape_games, "_get_image", lambda url: fetched.append(url) or b"x")
    monkeypatch.setattr(scrape_games, "face_focus", lambda data: (40.0, 30.0, 1.5))
    monkeypatch.setattr(scrape_games, "avatar_crop", crop)
    monkeypatch.setattr(scrape_games, "upload_file", upload)
    return team, fetched


def _avatars(db: Session) -> dict[str, str | None]:
    return {i.url: i.avatar_url for i in db.query(PlayerImage)}


def test_sync_team_players_stores_avatar_copy_once(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    uploads: list[tuple] = []

    def upload(data: bytes, content_type: str) -> str:
        uploads.append((data, content_type))
        return "https://cdn/av.webp"

    team, fetched = _avatar_setup(db_session, monkeypatch, lambda d, f: b"w", upload)

    scrape_games.sync_team_players(db_session, team)

    assert set(_avatars(db_session).values()) == {"https://cdn/av.webp"}
    assert {u[1] for u in uploads} == {"image/webp"}
    scrape_games.sync_team_players(db_session, team)
    assert len(fetched) == 2


def test_sync_team_players_backfills_avatar_for_already_focused_image(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team, fetched = _avatar_setup(
        db_session, monkeypatch, lambda d, f: b"w", lambda d, c: "https://cdn/av.webp"
    )
    for image in db_session.query(PlayerImage):
        image.focus_x, image.focus_y, image.zoom = 1.0, 2.0, 1.0
    db_session.commit()

    scrape_games.sync_team_players(db_session, team)

    assert _avatars(db_session)["https://cdn/admin.png"] == "https://cdn/av.webp"
    assert "https://cdn/admin.png" in fetched


def test_sync_team_players_avatar_falls_back_to_url_when_uncroppable(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team, fetched = _avatar_setup(db_session, monkeypatch, lambda d, f: None, lambda d, c: "unused")

    scrape_games.sync_team_players(db_session, team)
    scrape_games.sync_team_players(db_session, team)

    assert _avatars(db_session)["https://cdn/admin.png"] == "https://cdn/admin.png"
    assert len(fetched) == 2


def test_sync_team_players_avatar_upload_failure_retries(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    from fastapi import HTTPException

    def upload(data: bytes, content_type: str) -> str:
        raise HTTPException(status_code=502)

    team, fetched = _avatar_setup(db_session, monkeypatch, lambda d, f: b"w", upload)

    scrape_games.sync_team_players(db_session, team)
    assert set(_avatars(db_session).values()) == {None}
    scrape_games.sync_team_players(db_session, team)
    assert len(fetched) == 4


def test_sync_team_players_keeps_avatars_stored_before_a_crash(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[bytes] = []

    def upload(data: bytes, content_type: str) -> str:
        calls.append(data)
        if len(calls) > 1:
            raise RuntimeError("redeploy mid-backfill")
        return "https://cdn/av.webp"

    team, _ = _avatar_setup(db_session, monkeypatch, lambda d, f: b"w", upload)

    with pytest.raises(RuntimeError):
        scrape_games.sync_team_players(db_session, team)
    db_session.rollback()

    assert "https://cdn/av.webp" in _avatars(db_session).values()


def _scoped_team(db_session: Session) -> Team:
    db_session.add(League(ibasketball_id=NEW_LEAGUE_ID, name="ליגה", url=f"{NEW_LEAGUE}{NEW_LEAGUE_ID}/", season=2026))
    db_session.flush()
    return _make_team(db_session)


def _scoped_feed(*events: dict) -> FakeApi:
    return FakeApi([], known_opponents=(OPP_SP_ID, 2002, 2003), team_leagues=(NEW_LEAGUE_ID,), by_month={2026: list(events)})


def _by_event(db_session: Session) -> dict[int, Game]:
    return {g.source_event_id: g for g in db_session.query(Game)}


def test_resync_flags_removed_offers_moved_as_reschedule_and_adds_new(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = _scoped_team(db_session)
    removed = {**FUTURE_EVENT, "id": 9003, "date": "2026-09-20T21:00:00", "teams": [OUR_SP_ID, 2002]}
    moved = {**FUTURE_EVENT, "id": 9004, "date": "2026-10-10T21:00:00", "teams": [OUR_SP_ID, 2003]}
    fake = _scoped_feed(FINAL_EVENT_AWAY, removed, moved)
    monkeypatch.setattr(scrape_games, "_get_json", fake)
    scrape_games.sync_team_games(db_session, team)

    reissued = {**moved, "id": 9104, "date": "2099-01-10T21:00:00"}
    added = {**FUTURE_EVENT, "id": 9005, "date": "2099-02-01T21:00:00"}
    fake.by_month = {2026: [FINAL_EVENT_AWAY, reissued, added]}
    scrape_games.sync_team_games(db_session, team)

    games = _by_event(db_session)
    assert games[9003].missing_from_source is True
    public = {g.id for g in db_session.scalars(select(Game).where(Game.is_public))}
    assert games[9003].id not in public
    vs_2003 = db_session.query(Game).filter(Game.opponent.has(name="Other 2003")).all()
    assert [g.source_event_id for g in vs_2003] == [9104]
    assert vs_2003[0].scheduled_at == datetime(2026, 10, 10, 21)
    assert vs_2003[0].scrape_suggestion["scheduled_at"].startswith("2099-01-10")
    assert vs_2003[0].id in public
    assert games[9005].id in public


def test_resync_clears_missing_flag_when_event_returns(db_session: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    team = _scoped_team(db_session)
    gone = {**FUTURE_EVENT, "id": 9003, "date": "2026-09-20T21:00:00", "teams": [OUR_SP_ID, 2002]}
    fake = _scoped_feed(FINAL_EVENT_AWAY, gone)
    monkeypatch.setattr(scrape_games, "_get_json", fake)
    scrape_games.sync_team_games(db_session, team)
    fake.by_month = {2026: [FINAL_EVENT_AWAY]}
    scrape_games.sync_team_games(db_session, team)
    assert _by_event(db_session)[9003].missing_from_source is True

    fake.by_month = {2026: [FINAL_EVENT_AWAY, gone]}
    scrape_games.sync_team_games(db_session, team)

    assert _by_event(db_session)[9003].missing_from_source is False


@pytest.mark.parametrize("scoped", [False, True])
def test_sync_never_flags_missing(scoped: bool, db_session: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    team = _scoped_team(db_session) if scoped else _make_team(db_session)
    played = Game(
        team_id=team.id, opponent=Opponent(name="Old"), is_home=True, scheduled_at=datetime(2026, 9, 5, 20),
        status=GameStatus.FINAL if scoped else GameStatus.SCHEDULED, source_event_id=1, team_score=1, opponent_score=0,
    )
    db_session.add(played)
    db_session.commit()
    fake = _scoped_feed(FINAL_EVENT_AWAY) if scoped else FakeApi([FINAL_EVENT_AWAY])
    monkeypatch.setattr(scrape_games, "_get_json", fake)

    scrape_games.sync_team_games(db_session, team)

    assert played.missing_from_source is False


def test_resync_does_not_flag_earlier_season_unscored_game(db_session: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    team = _scoped_team(db_session)
    old = Game(
        team_id=team.id, opponent=Opponent(name="Old"), is_home=True, scheduled_at=datetime(2025, 3, 1, 20),
        status=GameStatus.SCHEDULED, source_event_id=1, is_scraped=True,
    )
    db_session.add(old)
    db_session.commit()
    dropped = {**FUTURE_EVENT, "id": 9003, "date": "2026-09-20T21:00:00", "teams": [OUR_SP_ID, 2002]}
    fake = _scoped_feed(FINAL_EVENT_AWAY, dropped)
    monkeypatch.setattr(scrape_games, "_get_json", fake)
    scrape_games.sync_team_games(db_session, team)
    fake.by_month = {2026: [FINAL_EVENT_AWAY]}

    scrape_games.sync_team_games(db_session, team)

    games = _by_event(db_session)
    assert games[1].missing_from_source is False
    assert games[9003].missing_from_source is True
