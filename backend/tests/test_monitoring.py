import logging
from types import SimpleNamespace

import pytest
import sentry_sdk.consts

from app import monitoring


def test_init_sentry_is_noop_without_dsn(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(monitoring, "settings", SimpleNamespace(sentry_dsn=""))
    calls: list[dict] = []
    monkeypatch.setattr(monitoring.sentry_sdk, "init", lambda **kw: calls.append(kw))
    monitoring.init_sentry()
    assert calls == []


def test_init_sentry_sends_no_pii(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(monitoring, "settings", SimpleNamespace(sentry_dsn="https://k@o1.ingest.sentry.io/2", sentry_traces_sample_rate=0.1))
    calls: list[dict] = []
    monkeypatch.setattr(monitoring.sentry_sdk, "init", lambda **kw: calls.append(kw))
    monitoring.init_sentry()
    (kwargs,) = calls
    assert kwargs["dsn"] == "https://k@o1.ingest.sentry.io/2"
    assert set(kwargs) <= set(sentry_sdk.consts.DEFAULT_OPTIONS)  # 3.x init() raises TypeError on unknown options
    assert kwargs["max_request_body_size"] == "never"
    assert kwargs["data_collection"] == {
        "user_info": False,
        "http_headers": {"request": {"mode": "denylist", "terms": ["forwarded", "real-ip"]}},
        "http_bodies": [],
        "cookies": {"mode": "off"},
        "url_query_params": {"mode": "off"},
        "stack_frame_variables": False,
        "database_query_data": False,
    }
    (logging_integration,) = kwargs["integrations"]
    assert logging_integration._breadcrumb_handler is None  # no log breadcrumbs
    assert logging_integration._logs_handler is None
    assert logging_integration._event_handler.level == logging.ERROR


def test_init_sentry_enables_tracing_without_leaking(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        monitoring, "settings", SimpleNamespace(sentry_dsn="https://k@o1.ingest.sentry.io/2", sentry_traces_sample_rate=0.1)
    )
    calls: list[dict] = []
    monkeypatch.setattr(monitoring.sentry_sdk, "init", lambda **kw: calls.append(kw))
    monitoring.init_sentry()
    (kwargs,) = calls
    assert kwargs["trace_propagation_targets"] == []
    assert callable(kwargs["traces_sampler"])
    assert "before_send" not in kwargs


def test_traces_sampler_always_keeps_writes(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(monitoring, "settings", SimpleNamespace(sentry_traces_sample_rate=0.05))
    sample = monitoring._traces_sampler
    assert sample({"asgi_scope": {"method": "POST"}}) == 1.0
    assert sample({"asgi_scope": {"method": "DELETE"}}) == 1.0
    assert sample({"asgi_scope": {"method": "GET"}}) == 0.05
    assert sample({}) == 0.05
    assert sample({"transaction_context": {"op": "scrape"}}) == 1.0
    assert sample({"transaction_context": {"op": "http.server"}, "asgi_scope": {"method": "GET"}}) == 0.05


def test_trace_scrape_starts_scrape_segment(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[dict] = []
    monkeypatch.setattr(monitoring.sentry_sdk, "start_span", lambda **kw: calls.append(kw))
    monitoring.trace_scrape("x")
    assert calls == [{"name": "x", "attributes": {"sentry.op": "scrape"}, "parent_span": None}]
