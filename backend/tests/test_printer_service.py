import threading
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from app.services import printer_service as ps_module
from app.services.printer_service import PrinterService


class _FakeTimer:
    def __init__(self, interval: float, function) -> None:
        self.interval, self.function = interval, function
        self.daemon = self.started = self.canceled = False

    def start(self) -> None:
        self.started = True

    def cancel(self) -> None:
        self.canceled = True


class _FakeSession:
    def __enter__(self) -> "_FakeSession":
        return self

    def __exit__(self, *_args) -> bool:
        return False


def _cloud(token: str | None = None) -> MagicMock:
    return MagicMock(token=token, email=None, password=None)


@pytest.fixture
def svc(monkeypatch) -> PrinterService:
    monkeypatch.setattr(ps_module.settings, "DEMO_MODE", False)
    return PrinterService(_cloud())


def test_demo_mode_disables_network_and_returns_demo_status(monkeypatch) -> None:
    monkeypatch.setattr(ps_module.settings, "DEMO_MODE", True)
    service = PrinterService(_cloud(token="tok"))
    monkeypatch.setattr(ps_module, "demo_printer_status", lambda s: {"serial": s})
    monkeypatch.setattr(
        ps_module, "demo_printer_statuses", lambda: {"S1": {"ok": True}}
    )
    session_cls = MagicMock()
    monkeypatch.setattr(ps_module, "Session", session_cls)

    service.configure_and_connect()
    service.reload()
    service.reload_printer("S1")
    service._connect(SimpleNamespace(serial="S1"))  # type: ignore[arg-type]

    assert service.get_client("S1") is None
    assert service.get_status("S1") == {"serial": "S1"}
    assert service.get_statuses() == {"S1": {"ok": True}}
    session_cls.assert_not_called()


def test_login_persists_token_credentials_and_reloads(svc, monkeypatch) -> None:
    save_tok, save_creds, reload_mock = MagicMock(), MagicMock(), MagicMock()
    monkeypatch.setattr(ps_module, "save_cloud_token", save_tok)
    monkeypatch.setattr(ps_module, "save_cloud_credentials", save_creds)
    monkeypatch.setattr(svc, "reload", reload_mock)

    def fake_login(code=None):
        assert code == "654321"
        svc.cloud_client.token, svc.cloud_client.email, svc.cloud_client.password = (
            "tok-new",
            "u@example.com",
            "pw",
        )

    svc.cloud_client.login.side_effect = fake_login
    svc.login("654321")
    save_tok.assert_called_once_with("tok-new")
    save_creds.assert_called_once_with("u@example.com", "pw")
    reload_mock.assert_called_once()
    assert svc.get_token() == "tok-new"

    save_tok.reset_mock()
    save_creds.reset_mock()
    svc.cloud_client.token = svc.cloud_client.password = None
    svc.save_token()
    svc.save_credentials()
    save_tok.assert_not_called()
    save_creds.assert_not_called()


def test_reauthenticate_cooldown_and_failure(svc, monkeypatch) -> None:
    login = MagicMock()
    monkeypatch.setattr(svc, "login", login)
    assert svc.reauthenticate() is True
    assert svc.reauthenticate() is False
    assert login.call_count == 1

    svc._last_reauth_at -= svc._reauth_cooldown + 1
    login.side_effect = RuntimeError("bad creds")
    assert svc.reauthenticate() is False
    login.side_effect = None
    assert svc.reauthenticate() is False
    assert login.call_count == 2


def test_reauthenticate_deduplicates_concurrent_callers(svc, monkeypatch) -> None:
    entered, waiting, release = threading.Event(), threading.Event(), threading.Event()
    calls = 0

    def slow_login() -> None:
        nonlocal calls
        calls += 1
        entered.set()
        release.wait(timeout=5)

    orig_wait_for = svc._reauth_condition.wait_for

    def tracked_wait_for(predicate, timeout=None):
        waiting.set()
        return orig_wait_for(predicate, timeout=timeout)

    monkeypatch.setattr(svc, "login", slow_login)
    monkeypatch.setattr(svc._reauth_condition, "wait_for", tracked_wait_for)
    results: list[bool] = []
    t1 = threading.Thread(target=lambda: results.append(svc.reauthenticate()))
    t2 = threading.Thread(target=lambda: results.append(svc.reauthenticate()))
    t1.start()
    assert entered.wait(timeout=5)
    t2.start()
    assert waiting.wait(timeout=5)
    release.set()
    t1.join(timeout=5)
    t2.join(timeout=5)
    assert not t1.is_alive() and not t2.is_alive()
    assert calls == 1 and results == [True, True]


def test_connect_happy_path_and_skips(svc, monkeypatch) -> None:
    monkeypatch.setattr(ps_module, "get_cloud_token", lambda: None)
    monkeypatch.setattr(ps_module, "BambuClient", MagicMock())
    svc._connect(SimpleNamespace(serial="SER1"))  # type: ignore[arg-type]
    assert svc.get_client("SER1") is None

    monkeypatch.setattr(ps_module, "get_cloud_token", lambda: "stored-tok")
    monkeypatch.setattr(ps_module.settings, "BAMBU_CLOUD_MQTT_HOST", "broker.example")
    monkeypatch.setattr(ps_module.settings, "BAMBU_CLOUD_MQTT_PORT", 8883)
    svc.cloud_client.get_user_id.return_value = "42"
    unconfigured = MagicMock(is_configured=False)
    monkeypatch.setattr(ps_module, "BambuClient", lambda: unconfigured)
    svc._connect(SimpleNamespace(serial="SER1"))  # type: ignore[arg-type]
    unconfigured.connect.assert_not_called()

    fake_client = MagicMock(is_configured=True)
    monkeypatch.setattr(ps_module, "BambuClient", lambda: fake_client)
    svc._connect(SimpleNamespace(serial="SER1"))  # type: ignore[arg-type]
    fake_client.configure.assert_called_once_with(
        "broker.example", "SER1", username="u_42", password="stored-tok", port=8883
    )
    fake_client.connect.assert_called_once()
    assert svc.get_client("SER1") is fake_client

    svc._connect(SimpleNamespace(serial="SER1"))  # type: ignore[arg-type]
    fake_client.connect.assert_called_once()


def test_connect_failure_race_and_overlap(svc, monkeypatch) -> None:
    svc.cloud_client.token = "tok"
    sched = MagicMock()
    monkeypatch.setattr(svc, "_schedule_reconnect", sched)
    svc.cloud_client.get_user_id.side_effect = RuntimeError("down")
    svc._connect(SimpleNamespace(serial="SER1"))  # type: ignore[arg-type]
    sched.assert_called_once_with("SER1")

    svc.cloud_client.get_user_id.side_effect = None
    svc.cloud_client.get_user_id.return_value = "42"
    stale = MagicMock(is_configured=True)
    stale.connect.side_effect = svc.disconnect
    monkeypatch.setattr(ps_module, "BambuClient", lambda: stale)
    svc._connect(SimpleNamespace(serial="SER1"))  # type: ignore[arg-type]
    stale.disconnect.assert_called_once()
    assert svc.get_client("SER1") is None

    sched.reset_mock()
    svc.cloud_client.get_user_id.side_effect = lambda: (
        svc._connect(SimpleNamespace(serial="SER1")),
        "42",
    )[1]  # type: ignore[arg-type]
    monkeypatch.setattr(
        ps_module, "BambuClient", lambda: MagicMock(is_configured=False)
    )
    svc._connect(SimpleNamespace(serial="SER1"))  # type: ignore[arg-type]
    sched.assert_called_once_with("SER1", delay=0.5)


def test_schedule_reconnect_dedup_fire_and_disconnect(svc, monkeypatch) -> None:
    timers: list[_FakeTimer] = []
    monkeypatch.setattr(
        ps_module.threading,
        "Timer",
        lambda i, fn: (t := _FakeTimer(i, fn), timers.append(t))[0],
    )
    existing = MagicMock()
    svc.clients["SER1"] = existing

    svc._schedule_reconnect("SER1", delay=10.0)
    svc._schedule_reconnect("SER1", delay=10.0)
    assert len(timers) == 1 and timers[0].interval == 10.0
    assert timers[0].started and timers[0].daemon

    svc.disconnect()
    assert timers[0].canceled and svc.clients == {} and svc._reconnect_timers == {}
    existing.disconnect.assert_called_once()

    reload_printer = MagicMock()
    monkeypatch.setattr(svc, "reload_printer", reload_printer)
    svc._schedule_reconnect("SER1", delay=5.0)
    assert timers[1].interval == 5.0 and timers[1].started
    timers[1].function()
    reload_printer.assert_called_once_with("SER1")
    assert svc._reconnect_timers == {}


def test_reload_printer_and_status_accessors(svc, monkeypatch) -> None:
    old = MagicMock()
    old.get_status.return_value = {"connected": True, "status": "RUNNING"}
    svc.clients["SER1"] = old
    assert svc.get_status("SER1") == {"connected": True, "status": "RUNNING"}
    assert svc.get_status("MISSING") == {"connected": False, "status": "no_data"}
    assert svc.get_statuses() == {"SER1": {"connected": True, "status": "RUNNING"}}

    monkeypatch.setattr(ps_module, "Session", lambda _e: _FakeSession())
    monkeypatch.setattr(
        ps_module.crud,
        "get_printer_by_serial",
        lambda session, serial: (
            SimpleNamespace(serial=serial) if serial == "SER1" else None
        ),
    )
    connect = MagicMock()
    monkeypatch.setattr(svc, "_connect", connect)
    svc.reload_printer("SER1")
    old.disconnect.assert_called_once()
    connect.assert_called_once()

    connect.reset_mock()
    svc.reload_printer("MISSING")
    connect.assert_not_called()
