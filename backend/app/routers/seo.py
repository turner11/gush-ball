import html
import re
from urllib.parse import urljoin
from xml.sax.saxutils import escape

from fastapi import APIRouter, Response
from fastapi.responses import HTMLResponse
from sqlalchemy import select

from app.config import settings
from app.deps import DbSession
from app.models import Club, Game, GameStatus, League, Opponent, Player, PlayerImage, Team
from app.models.game import _israel_now

router = APIRouter(tags=["seo"])

# stats is members-only (#249) and noindexed, so it is not listed
TEAM_PAGES = ("schedule", "standings", "roster", "media", "posts")


def _url_slug(item: Team | Club) -> str:
    # ponytail: team or club; mirrors frontend teamSlug (useSelectedTeam.js); change both
    slug = re.sub(r"\s+", "_", re.sub(r"[^a-z0-9_\s]", "", (item.name_en or "").lower()).strip())
    return slug or str(item.id)


@router.get("/sitemap.xml")
def sitemap(db: DbSession) -> Response:
    base = settings.public_url.rstrip("/")
    paths: list[str] = ["about", "accessibility"]
    for team in db.scalars(select(Team).order_by(Team.id)):
        slug = _url_slug(team)
        paths += [slug, *(f"{slug}/{page}" for page in TEAM_PAGES)]
    clubs_with_teams = select(Club).where(Club.name.in_(select(Team.club))).order_by(Club.id)
    paths += [f"clubs/{_url_slug(club)}" for club in db.scalars(clubs_with_teams)]
    paths += [f"players/{pid}" for pid in db.scalars(select(Player.id).where(Player.deleted_at.is_(None), Player.id.in_(select(PlayerImage.player_id))).order_by(Player.id))]
    urls = "".join(f"<url><loc>{escape(f'{base}/{path}')}</loc></url>" for path in paths)
    xml = f'<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">{urls}</urlset>'
    return Response(xml, media_type="application/xml")


# ponytail: mirrors router/index.js meta (title, description); change both
_HOME_DESCRIPTION = "האתר של {team}: משחקים ותוצאות, טבלת הליגה, שחקנים, חדשות ומדיה."
_PAGE_META = {
    "schedule": ("לוח משחקים", "לוח המשחקים והתוצאות של {team}."),
    "standings": ("טבלה", "טבלת הליגה והמיקום של {team}."),
    "roster": ("שחקנים", "סגל השחקנים של {team}."),
    "media": ("מדיה", "תמונות, סרטונים וקישורים של {team}."),
    "posts": ("עדכונים", "העדכונים והחדשות של {team}."),
}
_GAME_DESCRIPTION = "משחק של {team}: תאריך, מקום ותוצאה."
_TITLE_MAX = 60
_RESERVED = ("admin", "join", "teams", "players", "clubs")


def _title(base: str, name_en: str | None) -> str:
    # ponytail: mirrors frontend pageTitle (lib/head.js); change both
    full = f"{base} · {name_en} · כדורסל"
    return full if name_en and len(full) <= _TITLE_MAX else f"{base} · כדורסל"


def _team_for_slug(db: DbSession, slug: str) -> Team | None:
    # mirrors useTeamFromRoute: url slug first, then numeric id
    teams = list(db.scalars(select(Team).order_by(Team.id)))
    slug = slug.lower()
    return next((t for t in teams if _url_slug(t) == slug), None) or next((t for t in teams if str(t.id) == slug), None)


def _club_for_slug(db: DbSession, slug: str) -> Club | None:
    slug = slug.lower()
    return next((c for c in db.scalars(select(Club).order_by(Club.id)) if _url_slug(c) == slug), None)


def _page_tags(db: DbSession, path: str) -> tuple[str, str, str | None, str] | None:
    """(title, description, image url, canonical path) for a public page, or None when the path is not covered."""
    parts = [p for p in path.split("/") if p]
    if len(parts) == 2 and parts[0] == "players":
        player = db.get(Player, int(parts[1])) if parts[1].isdigit() else None
        if player is None or player.deleted_at is not None:
            return None
        photo = db.scalar(select(PlayerImage.url).where(PlayerImage.player_id == player.id).order_by(PlayerImage.id))
        return _title(f"{player.name} · {player.team.name}", player.name_en), f"פרופיל {'מאמן' if player.is_coach else 'שחקן'} של {player.team.name}.", photo or player.team.logo_url, f"/players/{player.id}"
    if len(parts) == 2 and parts[0] == "clubs":
        club = _club_for_slug(db, parts[1])
        if club is None:
            return None
        teams = list(db.scalars(select(Team).where(Team.club == club.name).order_by(Team.id)))
        description = f"הקבוצות של {club.name}: {', '.join(t.name for t in teams)}." if teams else f"מועדון {club.name}."
        return _title(f"מועדון {club.name}", club.name_en), description, next((t.logo_url for t in teams if t.logo_url), None), f"/clubs/{_url_slug(club)}"
    team = _team_for_slug(db, parts[0]) if parts and parts[0] not in _RESERVED else None
    if team is None:
        return None
    canonical = "/" + "/".join([_url_slug(team), *parts[1:]])
    if len(parts) == 1:
        return _title(team.name, team.name_en), _HOME_DESCRIPTION.format(team=team.name), team.logo_url, canonical
    if len(parts) == 2 and parts[1] in _PAGE_META:
        title, description = _PAGE_META[parts[1]]
        return _title(f"{title} · {team.name}", team.name_en), description.format(team=team.name), team.logo_url, canonical
    if len(parts) == 3 and parts[1] == "games" and parts[2].isdigit():
        game = db.get(Game, int(parts[2]))
        if game is None or game.team_id != team.id or not game.is_public:
            return None
        opponent = db.get(Opponent, game.opponent_id)
        scored = game.status == GameStatus.FINAL and game.team_score is not None and game.opponent_score is not None
        description = f"{team.name} {game.team_score} – {game.opponent_score} {opponent.name}" if scored else _GAME_DESCRIPTION.format(team=team.name)
        return _title(f"{team.name} נגד {opponent.name}", team.name_en), description, team.logo_url, canonical
    return None


def _attr(value: str) -> str:
    # Caddy executes the included body as a template, so braces must not survive either
    return html.escape(value, quote=True).replace("{", "&#123;").replace("}", "&#125;")


@router.get("/og", response_class=HTMLResponse)
def og_tags(db: DbSession, path: str = "", body: bool = False) -> str:
    """Per-page title/description/og/canonical tags, spliced into index.html by Caddy; empty = keep the defaults.
    With body=1: a crawlable HTML fragment (team home, club page) that Caddy puts inside #app until Vue mounts."""
    if body:
        return _page_body(db, path)
    tags = _page_tags(db, path)
    if tags is None:
        return ""
    title, description, image, canonical = tags
    base = settings.public_url.rstrip("/")
    image_url = urljoin(base + "/", image) if image else f"{base}/logo.jpg"
    title, description, image_url = _attr(title), _attr(description), _attr(image_url)
    return "\n".join(
        [
            f"<title>{title}</title>",
            f'<meta name="description" content="{description}" />',
            f'<meta property="og:title" content="{title}" />',
            f'<meta property="og:description" content="{description}" />',
            f'<meta property="og:image" content="{image_url}" />',
            f'<link rel="canonical" href="{_attr(base + canonical)}" />',
        ]
    )


def _date(game: Game) -> str:
    return f"{game.scheduled_at:%d.%m.%Y}"


def _link(href: str, label: str) -> str:
    return f'<li><a class="section-link" href="{_attr(href)}">{_attr(label)}</a></li>'


def _links(items: list[str]) -> str:
    return f'<ul class="flex flex-wrap gap-x-6 gap-2 mt-2">{"".join(items)}</ul>'


def _header(title: str, name_en: str | None, eyebrow: str | None) -> str:
    return (
        '<header class="page-header"><div>'
        + (f'<p class="eyebrow">{_attr(eyebrow)}</p>' if eyebrow else "")
        + f'<h1 class="page-title">{_attr(title)}</h1>'
        + (f'<p class="mt-1 text-lg font-semibold text-muted"><bdi lang="en">{_attr(name_en)}</bdi></p>' if name_en else "")
        + "</div></header>"
    )


def _main(content: str) -> str:
    return f'<main class="mx-auto w-full max-w-6xl px-4 pt-6 pb-10 sm:px-6 sm:pt-10 space-y-6">{content}</main>'


def _page_body(db: DbSession, path: str) -> str:
    parts = [p for p in path.split("/") if p]
    if len(parts) == 2 and parts[0] == "clubs":
        club = _club_for_slug(db, parts[1])
        return _club_body(db, club) if club else ""
    if len(parts) == 1 and parts[0] not in _RESERVED:
        team = _team_for_slug(db, parts[0])
        return _team_body(db, team) if team else ""
    return ""


def _team_games(db: DbSession, team: Team, slug: str) -> str:
    base = select(Game).where(Game.team_id == team.id, Game.is_public)
    last = db.scalar(
        base.where(
            Game.status == GameStatus.FINAL,
            Game.team_score.is_not(None),
            Game.opponent_score.is_not(None),
        ).order_by(Game.scheduled_at.desc())
    )
    nxt = db.scalar(
        base.where(
            Game.status == GameStatus.SCHEDULED, Game.scheduled_at >= _israel_now()
        ).order_by(Game.scheduled_at)
    )
    lines = []
    if last:
        opponent = db.get(Opponent, last.opponent_id).name
        text = f"תוצאה אחרונה: {team.name} {last.team_score} – {last.opponent_score} {opponent} · {_date(last)}"
        lines.append(
            f'<p class="tabular-nums"><a href="/{slug}/games/{last.id}">{_attr(text)}</a></p>'
        )
    if nxt:
        text = f"המשחק הבא: נגד {db.get(Opponent, nxt.opponent_id).name} · {_date(nxt)}"
        lines.append(f'<p><a href="/{slug}/games/{nxt.id}">{_attr(text)}</a></p>')
    return f'<div class="card space-y-3">{"".join(lines)}</div>' if lines else ""


def _team_body(db: DbSession, team: Team) -> str:
    slug = _url_slug(team)
    club = db.scalar(select(Club).where(Club.name == team.club)) if team.club else None
    league = (
        db.scalar(select(League.name).where(League.url == team.ibasketball_league_url))
        if team.ibasketball_league_url
        else None
    )
    facts = [
        f"מועדון {team.club}" if team.club else None,
        league,
        f"מגרש בית: {team.home_court_address}" if team.home_court_address else None,
    ]
    facts_html = (
        f'<p class="text-muted">{_attr(" · ".join(f for f in facts if f))}</p>'
        if any(facts)
        else ""
    )
    links = [_link(f"/{slug}/{page}", _PAGE_META[page][0]) for page in TEAM_PAGES]
    if club:
        links.append(_link(f"/clubs/{_url_slug(club)}", f"מועדון {club.name}"))
    return _main(
        _header(team.name, team.name_en, team.club)
        + facts_html
        + _team_games(db, team, slug)
        + _links(links)
    )


def _club_body(db: DbSession, club: Club) -> str:
    teams = db.scalars(select(Team).where(Team.club == club.name).order_by(Team.id))
    links = [_link(f"/{_url_slug(t)}", t.name) for t in teams]
    return _main(_header(club.name, club.name_en, "מועדון") + (_links(links) if links else ""))
