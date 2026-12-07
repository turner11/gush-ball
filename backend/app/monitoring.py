import logging

import sentry_sdk
from sentry_sdk.integrations.logging import LoggingIntegration

from app.config import settings


def init_sentry() -> None:
    """Start error reporting; no-op when SENTRY_DSN is unset (dev/CI). Shared by the API and the scrape CLI."""
    if not settings.sentry_dsn:
        return
    sentry_sdk.init(
        dsn=settings.sentry_dsn,
        # The default "medium" sends JSON bodies (signup email, passwords) even without PII.
        max_request_body_size="never",
        data_collection={
            "user_info": False,  # no user id/email/username; the IP-carrying headers are handled by http_headers
            # Coolify/Caddy set both; 3.x no longer filters them when PII is off.
            "http_headers": {"request": {"mode": "denylist", "terms": ["forwarded", "real-ip"]}},
            "http_bodies": [],  # 3.x-native body opt-out, alongside max_request_body_size
            "cookies": {"mode": "off"},
            # /auth/google/callback carries the OAuth code; also keeps it out of span attributes.
            "url_query_params": {"mode": "off"},
            # Frame locals would carry payload.email / payload.password in auth routes.
            "stack_frame_variables": False,
            # SQL params carry emails, hashes and tokens.
            "database_query_data": False,
        },
        # level=None / breadcrumb_level=None: no log breadcrumbs (auth.py logs login identifiers, which can be emails).
        # ERROR logs still become events.
        integrations=[LoggingIntegration(level=None, event_level=logging.ERROR, breadcrumb_level=None)],
        traces_sampler=_traces_sampler,
        # No downstream Sentry service: don't add sentry-trace/baggage headers to ibasketball or Google calls.
        trace_propagation_targets=[],
    )


def _traces_sampler(sampling_context: dict) -> float:
    """Scrapes and writes are always kept: both are rare. Public reads are the volume, so they use the env rate."""
    if sampling_context.get("transaction_context", {}).get("op") == "scrape":
        return 1.0
    method = sampling_context.get("asgi_scope", {}).get("method")
    if method is not None and method not in ("GET", "HEAD", "OPTIONS"):
        return 1.0
    return settings.sentry_traces_sample_rate


def trace_scrape(name: str):
    """One root segment per scrape kind (each gets its own 1,000-span budget). _traces_sampler keeps it; inert without init."""
    return sentry_sdk.start_span(name=name, attributes={"sentry.op": "scrape"}, parent_span=None)
