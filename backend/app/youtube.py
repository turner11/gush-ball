import re
from urllib.parse import parse_qs, urlsplit

_YOUTUBE_HOSTS = {"youtu.be", "youtube.com", "www.youtube.com", "m.youtube.com"}
_YOUTUBE_ID = re.compile(r"[A-Za-z0-9_-]{11}")


def youtube_id(url: str) -> str | None:
    """The video id of a YouTube watch / youtu.be / shorts / embed link, or None for anything else.

    Exact host set (not endswith) and an id the frontend's VideoCard can embed. Stricter than frontend/src/lib/youtube.js,
    which accepts any *youtube.com host: a link this rejects is just compared as its raw URL."""
    parts = urlsplit(url)
    if parts.hostname == "youtu.be":
        video_id = parts.path.lstrip("/")
    elif parts.hostname in _YOUTUBE_HOSTS and parts.path == "/watch":
        video_id = parse_qs(parts.query).get("v", [""])[0]
    elif parts.hostname in _YOUTUBE_HOSTS and (m := re.fullmatch(r"/(?:shorts|embed)/([^/]+)", parts.path)):
        video_id = m.group(1)
    else:
        return None
    return video_id if _YOUTUBE_ID.fullmatch(video_id) else None
