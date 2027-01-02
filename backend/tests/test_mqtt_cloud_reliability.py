import json
import subprocess
import sys
import threading
import uuid
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
import requests

from app.api.routes import bambu as bambu_routes
from app.api.routes.bambu import (
    BambuLoginRequest,
    BambuVerifyRequest,
    login_start,
    login_verify,
)
from app.core.bambu_exceptions import CodeRequiredError
from app.models import Printer, PrinterTraySpool, PrintJob, Spool
from app.services.bambu_client import BambuClient
from app.services.bambu_cloud import BambuCloudClient, is_allowed_cover_url
from app.services.notifications import send_push_to_all
from app.services.printer_service import PrinterService

# ---------------------------------------------------------------------------
# 1. Cover URL SSRF hardening
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "url",
    [
        "http://127.0.0.1:8080\\@bambulab.com/path.jpg",
        "https://127.0.0.1:8080\\@bambulab.com/path.jpg",
        "https://user:pass@bambulab.com/cover.jpg",
        "https://@bambulab.com/cover.jpg",
        "http://public-cdn.bblmw.com/cover.jpg",
        "https://public-cdn.bblmw.com:8443/cover.jpg",
        "https://public-cdn.bblmw.com/cover.jpg\r\nX-Injected: 1",
        "https://public-cdn.bblmw.com/cover image.jpg",
        "https://bambulab.com\\@evil.example/cover.jpg",
        "https://evil.com%3f.bambulab.com/cover.jpg",
        "https://.bambulab.com/cover.jpg",
        "",
    ],
)
def test_cover_url_rejects_ssrf_and_smuggling_variants(url: str) -> None:
    assert not is_allowed_cover_url(url)


def test_cover_url_allows_clean_https_and_passes_normalized_url(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert is_allowed_cover_url("https://public-cdn.bblmw.com/cover/a.jpg")
    assert is_allowed_cover_url("https://BAMBULAB.COM:443/cover/a.jpg")

    seen_urls: list[str] = []

    class FakeResp:
        is_redirect = False
        status_code = 200
        headers = {"Content-Type": "image/jpeg"}

        def __enter__(self) -> "FakeResp":
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def raise_for_status(self) -> None:
            return None

        def iter_content(self, chunk_size: int = 65536):
            yield b"\xff\xd8\xff"

    def fake_get(url: str, **_kwargs: object) -> FakeResp:
        seen_urls.append(url)
        return FakeResp()

    monkeypatch.setattr("app.services.bambu_cloud.requests.get", fake_get)
    cloud = BambuCloudClient()

    assert cloud.download_cover_image("http://127.0.0.1:8080\\@bambulab.com/x") is None
    assert seen_urls == []

    result = cloud.download_cover_image("https://BAMBULAB.COM:443/cover/a.jpg")
    assert result == (b"\xff\xd8\xff", "image/jpeg")
    assert seen_urls == ["https://bambulab.com:443/cover/a.jpg"]


# ---------------------------------------------------------------------------
# 2. _save_print_job_init epoch guard & RUNNING edge _clear_finish_request
# ---------------------------------------------------------------------------


def test_handle_print_update_clears_finish_request_with_run_epoch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = BambuClient()
    cleared: list[tuple[str | None, int | None]] = []
    started: list[str | None] = []

    monkeypatch.setattr(
        client,
        "_clear_finish_request",
        lambda task_id, epoch=None: cleared.append((task_id, epoch)),
    )
    monkeypatch.setattr(
        client, "_on_print_started", lambda task_id=None: started.append(task_id)
    )

    client._handle_print_update({"gcode_state": "RUNNING", "task_id": "99"})

    assert started == ["99"]
    assert cleared == [("99", client._run_epoch)]


def test_save_print_job_init_allows_direct_call_without_run_epoch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = BambuClient()
    client.serial = "SERIAL-1"
    # Bare client with empty _current_status (no gcode_state="RUNNING")
    executed: list[object] = []
    committed = False

    class FakeSession:
        def __enter__(self) -> "FakeSession":
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def exec(self, _stmt: object) -> SimpleNamespace:
            return SimpleNamespace(first=lambda: None)

        def execute(self, stmt: object) -> None:
            executed.append(stmt)

        def commit(self) -> None:
            nonlocal committed
            committed = True

    monkeypatch.setattr(
        client,
        "_fetch_cloud_task",
        lambda _tid: {"id": "77", "status": 4, "title": "Direct", "weight": 10.0},
    )
    monkeypatch.setattr(client, "_active_spool", lambda _s: None)
    monkeypatch.setattr("app.services.bambu_client.Session", lambda _e: FakeSession())

    client._save_print_job_init("77")

    assert committed is True
    assert len(executed) == 2


def test_save_print_job_init_skips_reopen_when_printer_finished_during_poll(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = BambuClient()
    client.serial = "SERIAL-1"
    # Prevent background thread spawn during _handle_print_update.
    monkeypatch.setattr(client, "_on_print_started", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(client, "_on_print_finished", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(client, "_clear_finish_request", lambda *_args, **_kwargs: None)

    client._handle_print_update({"gcode_state": "RUNNING", "task_id": "55"})
    run_epoch = client._run_epoch

    def fetch_and_transition(_task_id: str | None) -> dict:
        # Printer finishes while cloud poll is in flight.
        client._handle_print_update({"gcode_state": "FINISH", "task_id": "55"})
        return {"id": "55", "status": 4, "title": "Benchy", "weight": 12.0}

    db_opened = False

    def fail_session(*_args: object, **_kwargs: object) -> object:
        nonlocal db_opened
        db_opened = True
        raise AssertionError("Session should not be opened after epoch transition")

    monkeypatch.setattr(client, "_fetch_cloud_task", fetch_and_transition)
    monkeypatch.setattr("app.services.bambu_client.Session", fail_session)

    client._save_print_job_init("55", run_epoch)

    assert db_opened is False


def test_save_print_job_init_skips_stale_epoch_even_if_running_again(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = BambuClient()
    client.serial = "SERIAL-1"
    monkeypatch.setattr(client, "_on_print_started", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(client, "_on_print_finished", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(client, "_clear_finish_request", lambda *_args, **_kwargs: None)

    client._handle_print_update({"gcode_state": "RUNNING", "task_id": "55"})
    old_epoch = client._run_epoch
    client._handle_print_update({"gcode_state": "FINISH", "task_id": "55"})
    client._handle_print_update({"gcode_state": "RUNNING", "task_id": "55"})

    assert client._run_epoch > old_epoch
    assert not client._is_run_still_active("55", old_epoch)

    monkeypatch.setattr(
        client,
        "_fetch_cloud_task",
        lambda _tid: (_ for _ in ()).throw(AssertionError("should not fetch")),
    )
    client._save_print_job_init("55", old_epoch)


def test_clear_finish_request_aborts_if_epoch_advances_after_lock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = BambuClient()
    monkeypatch.setattr(client, "_on_print_started", lambda *_a, **_k: None)
    monkeypatch.setattr(client, "_on_print_finished", lambda *_a, **_k: None)
    client._handle_print_update({"gcode_state": "RUNNING", "task_id": "88"})
    client.serial = "SERIAL-1"
    run_epoch = client._run_epoch

    job = PrintJob(id=uuid.uuid4(), title="Done", status=2, bambu_task_id="88")
    committed = False
    locked = False

    class FakeSession:
        def __enter__(self) -> "FakeSession":
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def exec(self, stmt: object) -> SimpleNamespace:
            nonlocal locked
            locked = stmt._for_update_arg is not None  # type: ignore[attr-defined]
            # Printer transitions to FINISH while waiting on the row lock.
            client._handle_print_update({"gcode_state": "FINISH", "task_id": "88"})
            return SimpleNamespace(first=lambda: job)

        def add(self, _obj: object) -> None:
            return None

        def commit(self) -> None:
            nonlocal committed
            committed = True

    monkeypatch.setattr("app.services.bambu_client.Session", lambda _e: FakeSession())

    client._clear_finish_request("88", run_epoch)

    assert locked is True
    assert committed is False
    assert job.status == 2


# ---------------------------------------------------------------------------
# 3. _current_status thread safety & consistent AMS snapshots
# ---------------------------------------------------------------------------


def test_current_status_thread_safety_and_defensive_copy(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = BambuClient()
    monkeypatch.setattr(client, "_sync_ams_trays", lambda *_args, **_kwargs: True)
    monkeypatch.setattr(client, "_on_print_started", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(client, "_on_print_finished", lambda *_args, **_kwargs: None)

    errors: list[BaseException] = []
    stop = threading.Event()

    def writer() -> None:
        try:
            for i in range(300):
                client._handle_print_update(
                    {
                        "mc_percent": i,
                        f"k{i % 25}": i,
                        "ams": {
                            "ams": [{"id": 0, "tray": [{"id": 0, "remain": i % 100}]}]
                        },
                    }
                )
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)
        finally:
            stop.set()

    def reader() -> None:
        try:
            while not stop.is_set():
                snap = client.get_status()
                # get_status() returns a shallow copy over immutable snapshots:
                # mutating top-level keys must never mutate internal state,
                # while nested dicts (such as ams) are read-only snapshots
                # replaced wholesale on incoming MQTT reports.
                snap["injected"] = True
                ams = snap.get("ams")
                if isinstance(ams, dict):
                    _ = ams["ams"][0]["tray"][0]["remain"]
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [
        threading.Thread(target=writer),
        threading.Thread(target=reader),
        threading.Thread(target=reader),
    ]
    for t in threads:
        t.start()
    for t in threads:
        t.join(5)

    assert errors == []
    final = client.get_status()
    assert "injected" not in final


def test_ams_sync_receives_consistent_snapshot(monkeypatch: pytest.MonkeyPatch) -> None:
    client = BambuClient()
    captured: list[tuple[dict, object, object]] = []
    synced = threading.Event()

    def fake_sync(ams: dict, _sig: str, vt_tray=None, tray_now=None) -> bool:
        captured.append((ams, vt_tray, tray_now))
        synced.set()
        return True

    monkeypatch.setattr(client, "_sync_ams_trays", fake_sync)
    monkeypatch.setattr(client, "_on_print_started", lambda *_args, **_kwargs: None)

    client._handle_print_update(
        {
            "tray_now": "254",
            "vt_tray": {"tag_uid": "EXT-1", "remain": 80},
            "ams": {"ams": [{"id": 0, "tray": [{"id": 0, "tag_uid": "T1"}]}]},
        }
    )
    # Immediately overwrite status with a different tray_now/vt_tray.
    client._handle_print_update(
        {
            "tray_now": "0",
            "vt_tray": {"tag_uid": "EXT-2", "remain": 10},
        }
    )

    assert synced.wait(2)
    ams, vt_tray, tray_now = captured[0]
    assert tray_now == "254"
    assert vt_tray == {"tag_uid": "EXT-1", "remain": 80}
    assert ams["ams"][0]["tray"][0]["tag_uid"] == "T1"


# ---------------------------------------------------------------------------
# 4. _on_disconnect triggers _start_reauth on auth error (4/5)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("code", [4, 5])
def test_on_disconnect_auth_error_triggers_reauth(
    monkeypatch: pytest.MonkeyPatch, code: int
) -> None:
    client = BambuClient()
    mqtt = MagicMock()
    client.client = mqtt
    reauth_calls = 0

    def fake_start_reauth() -> None:
        nonlocal reauth_calls
        reauth_calls += 1

    monkeypatch.setattr(client, "_start_reauth", fake_start_reauth)

    client._on_disconnect(mqtt, None, None, SimpleNamespace(value=code), None)

    assert client._auth_error is True
    assert reauth_calls == 1
    mqtt.disconnect.assert_called_once()


def test_on_disconnect_non_auth_does_not_trigger_reauth(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = BambuClient()
    mqtt = MagicMock()
    client.client = mqtt
    reauth_calls = 0
    monkeypatch.setattr(
        client,
        "_start_reauth",
        lambda: (_ for _ in ()).throw(AssertionError("unexpected")),
    )

    client._on_disconnect(mqtt, None, None, SimpleNamespace(value=0), None)

    assert client._auth_error is False
    assert reauth_calls == 0


# ---------------------------------------------------------------------------
# 5. Sign-out race, singleton credential pollution, and timer cancel
# ---------------------------------------------------------------------------


def test_connect_cannot_resurrect_token_after_sign_out(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cloud = BambuCloudClient()
    service = PrinterService(cloud)
    printer = Printer(name="P1S", serial="SER-RACE")

    def stale_get_token() -> str:
        # Simulate sign-out landing while token lookup is in flight.
        cloud.reset_session()
        return "stale-token"

    monkeypatch.setattr("app.services.printer_service.get_cloud_token", stale_get_token)
    monkeypatch.setattr("app.services.printer_service.settings.DEMO_MODE", False)

    service._connect(printer)

    assert cloud.token is None
    assert "SER-RACE" not in service.clients


def test_failed_login_does_not_pollute_singleton_credentials(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cloud = BambuCloudClient()
    cloud.email = "good@example.com"
    cloud.password = "good-secret"

    class FailResp:
        status_code = 401
        text = "unauthorized"

        def raise_for_status(self) -> None:
            raise requests.HTTPError("401")

    monkeypatch.setattr(
        "app.services.bambu_cloud.requests.post", lambda *a, **k: FailResp()
    )

    with pytest.raises(requests.HTTPError):
        cloud.login(email="bad@example.com", password="wrong")

    assert cloud.email == "good@example.com"
    assert cloud.password == "good-secret"
    assert cloud.token is None


def test_login_routes_keep_pending_creds_off_singleton_until_verify_succeeds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.services.printer_service import printer_service

    cloud = printer_service.cloud_client
    cloud.reset_session()
    bambu_routes._pending_login = False
    bambu_routes._pending_credentials = None

    seen: list[tuple[str | None, str | None, str | None]] = []

    def fake_login(
        code: str | None = None,
        *,
        email: str | None = None,
        password: str | None = None,
    ) -> None:
        seen.append((code, email, password))
        if code is None:
            raise CodeRequiredError()
        cloud.email = email
        cloud.password = password
        cloud.token = "verified-token"

    monkeypatch.setattr("app.api.routes.bambu.get_cloud_token", lambda: None)
    monkeypatch.setattr(printer_service, "login", fake_login)

    start_res = login_start(BambuLoginRequest(email="2fa@example.com", password="pw"))
    assert start_res["requireCode"] is True
    assert cloud.email is None
    assert cloud.password is None

    verify_res = login_verify(BambuVerifyRequest(code="654321"))
    assert verify_res["message"] == "Login successful"
    assert seen == [
        (None, "2fa@example.com", "pw"),
        ("654321", "2fa@example.com", "pw"),
    ]
    assert cloud.email == "2fa@example.com"
    assert cloud.password == "pw"
    cloud.reset_session()


def test_reload_printer_cancels_and_pops_reconnect_timer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    service = PrinterService(BambuCloudClient())
    timer = MagicMock()
    service._reconnect_timers["SER-TIMER"] = timer

    class EmptySession:
        def __enter__(self) -> "EmptySession":
            return self

        def __exit__(self, *_args: object) -> None:
            return None

    monkeypatch.setattr("app.services.printer_service.settings.DEMO_MODE", False)
    monkeypatch.setattr(
        "app.services.printer_service.Session", lambda _e: EmptySession()
    )
    monkeypatch.setattr(
        "app.services.printer_service.crud.get_printer_by_serial",
        lambda **_kwargs: None,
    )

    service.reload_printer("SER-TIMER")

    timer.cancel.assert_called_once()
    assert "SER-TIMER" not in service._reconnect_timers


# ---------------------------------------------------------------------------
# 6. Unmapped deduction fallback_weight & FOR UPDATE locking
# ---------------------------------------------------------------------------


def test_unmapped_deduction_uses_job_weight_and_locks_spool() -> None:
    client = BambuClient()
    spool_id = uuid.uuid4()
    spool = Spool(
        id=spool_id,
        filament_id=uuid.uuid4(),
        total_weight_g=1000.0,
        remaining_g=800.0,
        remaining_unknown=False,
    )

    executed_selects: list[object] = []
    subtracted: list[tuple[uuid.UUID, float]] = []

    class FakeExecResult:
        def first(self) -> Spool:
            return spool

    class FakeSession:
        def exec(self, stmt: object) -> FakeExecResult:
            executed_selects.append(stmt)
            return FakeExecResult()

    client._subtract_spool_weight = lambda _s, sp, g: subtracted.append((sp.id, g))  # type: ignore[method-assign]

    client._deduct_filament_from_spools(
        FakeSession(),  # type: ignore[arg-type]
        {"id": "101", "amsDetailMapping": []},  # weight omitted in finish payload
        preferred_spool_id=spool_id,
        fallback_weight=37.5,
    )

    assert subtracted == [(spool_id, 37.5)]
    assert len(executed_selects) == 1
    stmt = executed_selects[0]
    assert stmt._for_update_arg is not None  # type: ignore[attr-defined]
    assert stmt.get_execution_options().get("populate_existing") is True  # type: ignore[attr-defined]

    # Negative or invalid weights must never add stock.
    subtracted.clear()
    client._deduct_filament_from_spools(
        FakeSession(),  # type: ignore[arg-type]
        {"id": "102", "weight": -10.0, "amsDetailMapping": []},
        preferred_spool_id=spool_id,
    )
    assert subtracted == []


def test_save_print_job_unmapped_does_not_claim_when_locked_spool_unknown(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = BambuClient()
    client.serial = "SER-UNMAPPED"
    spool_id = uuid.uuid4()
    job = PrintJob(
        id=uuid.uuid4(),
        title="Test",
        status=4,
        weight=25.0,
        spool_id=spool_id,
        device_id="SER-UNMAPPED",
        bambu_task_id="777",
    )
    locked_spool = Spool(
        id=spool_id,
        filament_id=uuid.uuid4(),
        total_weight_g=1000.0,
        remaining_g=1000.0,
        remaining_unknown=True,
    )

    claim_called = False
    select_idx = 0

    class FakeResult:
        def __init__(self, val: object) -> None:
            self._val = val

        def first(self) -> object:
            return self._val

        def all(self) -> list[object]:
            return []

    class FakeSession:
        def __enter__(self) -> "FakeSession":
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def exec(self, stmt: object) -> FakeResult:
            nonlocal select_idx
            select_idx += 1
            sql = str(stmt)
            if "printjob" in sql.lower():
                return FakeResult(job)
            return FakeResult(locked_spool)

        def get(self, _model: object, _pk: object) -> Spool:
            # Simulates stale unlocked read seeing remaining_unknown=False
            return Spool(
                id=spool_id,
                filament_id=locked_spool.filament_id,
                total_weight_g=1000.0,
                remaining_g=500.0,
                remaining_unknown=False,
            )

        def add(self, _obj: object) -> None:
            return None

        def execute(self, _stmt: object) -> SimpleNamespace:
            return SimpleNamespace(rowcount=0)

        def commit(self) -> None:
            return None

    def fail_claim(_session: object, _job_id: object) -> bool:
        nonlocal claim_called
        claim_called = True
        return True

    monkeypatch.setattr("app.services.bambu_client.Session", lambda _e: FakeSession())
    monkeypatch.setattr(client, "_active_spool", lambda _s: None)
    monkeypatch.setattr(client, "_claim_filament_deduction", fail_claim)
    monkeypatch.setattr(
        "app.services.bambu_client.notify_print_finished", lambda **_k: None
    )

    client._save_print_job(
        "777",
        "FINISH",
        {"id": "777", "status": 2, "title": "Test", "amsDetailMapping": []},
    )

    assert claim_called is False


# ---------------------------------------------------------------------------
# 7. Push notification stale response & chunk error isolation
# ---------------------------------------------------------------------------


def test_send_push_does_not_reuse_failed_response_across_retry(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class FakeSession:
        def __enter__(self) -> "FakeSession":
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def exec(self, _stmt: object) -> SimpleNamespace:
            return SimpleNamespace(all=lambda: ["ExponentPushToken[a]"])

    class Failing500Resp:
        def raise_for_status(self) -> None:
            raise requests.HTTPError("500")

        def json(self) -> dict:
            # Would falsely report ok if stale response were reused!
            return {"data": [{"status": "ok"}]}

    attempts = 0

    def fake_post(*_args: object, **_kwargs: object) -> Failing500Resp:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return Failing500Resp()
        raise requests.ConnectionError("network down")

    monkeypatch.setattr("app.services.notifications.settings.DEMO_MODE", False)
    monkeypatch.setattr("app.services.notifications.Session", lambda _e: FakeSession())
    monkeypatch.setattr("app.services.notifications.requests.post", fake_post)

    assert send_push_to_all(title="Done", body="Test") == 0
    assert attempts == 2


def test_send_push_succeeds_on_retry_after_500(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class FakeSession:
        def __enter__(self) -> "FakeSession":
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def exec(self, _stmt: object) -> SimpleNamespace:
            return SimpleNamespace(all=lambda: ["ExponentPushToken[retry]"])

    class Failing500Resp:
        def raise_for_status(self) -> None:
            raise requests.HTTPError("500")

    class OkResp:
        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict:
            return {"data": [{"status": "ok"}]}

    attempts = 0

    def fake_post(*_args: object, **_kwargs: object) -> object:
        nonlocal attempts
        attempts += 1
        return Failing500Resp() if attempts == 1 else OkResp()

    monkeypatch.setattr("app.services.notifications.settings.DEMO_MODE", False)
    monkeypatch.setattr("app.services.notifications.Session", lambda _e: FakeSession())
    monkeypatch.setattr("app.services.notifications.requests.post", fake_post)

    assert send_push_to_all(title="Done", body="Test") == 1
    assert attempts == 2


def test_send_push_handles_malformed_tickets_and_cleanup_db_errors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tokens = ["t1", "t2", "t3", "t4"]
    session_calls = 0

    class FakeSession:
        def __enter__(self) -> "FakeSession":
            nonlocal session_calls
            session_calls += 1
            if session_calls == 2:
                raise RuntimeError("db temporarily unavailable")
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def exec(self, _stmt: object) -> SimpleNamespace:
            return SimpleNamespace(all=lambda: tokens)

    class OkResp:
        def __init__(self, payload: object) -> None:
            self._payload = payload

        def raise_for_status(self) -> None:
            return None

        def json(self) -> object:
            return self._payload

    responses = iter(
        [
            {"data": "not-a-list"},
            {
                "data": [
                    {"status": "error", "details": {"error": "DeviceNotRegistered"}}
                ]
            },
            {"data": ["not-a-dict"]},
            {"data": [{"status": "ok"}]},
        ]
    )

    monkeypatch.setattr("app.services.notifications.settings.DEMO_MODE", False)
    monkeypatch.setattr("app.services.notifications.BATCH_SIZE", 1)
    monkeypatch.setattr("app.services.notifications.Session", lambda _e: FakeSession())
    monkeypatch.setattr(
        "app.services.notifications.requests.post",
        lambda *_a, **_k: OkResp(next(responses)),
    )

    assert send_push_to_all(title="Done", body="Test") == 1


# ---------------------------------------------------------------------------
# 8. Hot-path optimizations (tuple signatures, batched SQL/cloud, lazy import)
# ---------------------------------------------------------------------------


def test_handle_print_update_skips_ams_signature_on_telemetry_deltas(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = BambuClient()
    synced: list[tuple[dict, object]] = []
    monkeypatch.setattr(
        client,
        "_sync_ams_trays",
        lambda ams, sig, *_a, **_k: synced.append((ams, sig)) or True,
    )
    monkeypatch.setattr(client, "_on_print_started", lambda *_a, **_k: None)
    monkeypatch.setattr(client, "_on_print_finished", lambda *_a, **_k: None)

    sig_calls = 0
    orig_sig = client._ams_signature_for

    def counting_sig(*args: object, **kwargs: object) -> object:
        nonlocal sig_calls
        sig_calls += 1
        return orig_sig(*args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(client, "_ams_signature_for", counting_sig)

    ams = {"ams": [{"id": 0, "tray": [{"id": 0, "tag_uid": "T1", "remain": 80}]}]}
    now = [100.0]
    monkeypatch.setattr("app.services.bambu_client.time.time", lambda: now[0])

    # First AMS report computes tuple signature and syncs once.
    client._handle_print_update({"ams": ams, "tray_now": "0"})
    assert sig_calls == 1
    assert isinstance(client._ams_signature, tuple)

    # Pure telemetry deltas (no ams/vt_tray/tray_now) skip _ams_signature_for.
    for pct in range(1, 20):
        client._handle_print_update({"mc_percent": pct, "nozzle_temper": 220.0})
    assert sig_calls == 1

    # An AMS change arriving within the 2s debounce window marks dirty, and
    # the next telemetry report after 2s still picks it up and syncs.
    now[0] = 101.0
    ams_updated = {
        "ams": [{"id": 0, "tray": [{"id": 0, "tag_uid": "T1", "remain": 70}]}]
    }
    client._handle_print_update({"ams": ams_updated})
    assert sig_calls == 2
    assert client._ams_dirty is True

    now[0] = 104.0
    client._handle_print_update({"mc_percent": 50})
    assert sig_calls == 3
    assert client._ams_dirty is False


def test_sync_ams_trays_batches_spool_and_tray_queries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = BambuClient()
    client.serial = "SER-BATCH"
    printer = Printer(id=uuid.uuid4(), name="X1C", serial="SER-BATCH")

    spools = [
        Spool(
            id=uuid.uuid4(),
            filament_id=uuid.uuid4(),
            total_weight_g=1000.0,
            remaining_g=900.0,
            remaining_unknown=False,
            tag_uid=f"TAG-{i}",
            printer_id=printer.id,
        )
        for i in range(8)
    ]
    tray_rows = [
        PrinterTraySpool(
            printer_id=printer.id,
            ams_id=i // 4,
            tray_id=i % 4,
            spool_id=spools[i].id,
        )
        for i in range(8)
    ]

    executed_sql: list[str] = []

    class FakeResult:
        def __init__(self, rows: list[object]) -> None:
            self._rows = rows

        def first(self) -> object:
            return self._rows[0] if self._rows else None

        def all(self) -> list[object]:
            return self._rows

    class FakeSession:
        def __enter__(self) -> "FakeSession":
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def exec(self, stmt: object) -> FakeResult:
            sql = str(stmt).lower()
            executed_sql.append(sql)
            if "from printer\n" in sql or "from printer " in sql:
                return FakeResult([printer])
            if "from printertrayspool" in sql:
                return FakeResult(tray_rows)
            if "from spool" in sql and "tag_uid" in sql:
                return FakeResult(spools)
            if "from spool" in sql:
                return FakeResult(spools[1:])
            return FakeResult([])

        def add(self, _obj: object) -> None:
            return None

        def flush(self) -> None:
            return None

        def commit(self) -> None:
            return None

    monkeypatch.setattr("app.services.bambu_client.Session", lambda _e: FakeSession())

    ams = {
        "ams": [
            {
                "id": unit_id,
                "tray": [
                    {
                        "id": tray_id,
                        "tag_uid": f"TAG-{unit_id * 4 + tray_id}",
                        "remain": 80,
                        "tray_type": "PLA",
                    }
                    for tray_id in range(4)
                ],
            }
            for unit_id in range(2)
        ]
    }
    assert client._sync_ams_trays_inner(ams, vt_tray=None, tray_now=0) is True
    # 4 batched queries total for 8 trays: Printer, Spool IN, PrinterTraySpool,
    # and active-spool unload check (no per-tray N+1 queries).
    assert len(executed_sql) == 4
    assert any("in" in sql and "tag_uid" in sql for sql in executed_sql)


def test_reconcile_open_jobs_fetches_cloud_task_list_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.services.printer_service import printer_service

    client = BambuClient()
    client.serial = "SER-RECON"

    open_rows = [
        ("task-1", None, None, None),
        ("task-2", None, None, None),
        ("task-3", None, None, None),
    ]

    class FakeResult:
        def __init__(self, rows: list[object]) -> None:
            self._rows = rows

        def all(self) -> list[object]:
            return self._rows

    select_calls = 0

    class FakeSession:
        def __enter__(self) -> "FakeSession":
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def exec(self, _stmt: object) -> FakeResult:
            nonlocal select_calls
            select_calls += 1
            if select_calls == 1:
                return FakeResult(open_rows)
            return FakeResult([])

    monkeypatch.setattr("app.services.bambu_client.Session", lambda _e: FakeSession())

    list_calls = 0

    def fake_get_print_tasks(limit: int = 20) -> list[dict]:
        nonlocal list_calls
        list_calls += 1
        assert limit == 100
        return [
            {"id": "task-1", "status": 2},
            {"id": "task-2", "status": 3},
            {"id": "task-3", "status": 2},
        ]

    monkeypatch.setattr(
        printer_service.cloud_client, "get_print_tasks", fake_get_print_tasks
    )
    saved: list[tuple[str | None, str | None, dict | None]] = []
    monkeypatch.setattr(
        client,
        "_save_print_job",
        lambda tid, state=None, task=None: saved.append((tid, state, task)),
    )

    client._reconcile_open_jobs()

    assert list_calls == 1
    assert [(tid, state) for tid, state, _ in saved] == [
        ("task-1", "FINISH"),
        ("task-2", "FAILED"),
        ("task-3", "FINISH"),
    ]


def test_reconcile_open_jobs_fails_fast_on_cloud_list_error_and_respects_class_patch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.services.printer_service import printer_service

    client = BambuClient()
    client.serial = "SER-RECON-ERR"
    open_rows = [("task-1", None, None, None), ("task-2", None, None, None)]

    class FakeSession:
        def __init__(self) -> None:
            self._calls = 0

        def __enter__(self) -> "FakeSession":
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def exec(self, _stmt: object) -> SimpleNamespace:
            self._calls += 1
            return SimpleNamespace(all=lambda: open_rows if self._calls == 1 else [])

    monkeypatch.setattr("app.services.bambu_client.Session", lambda _e: FakeSession())

    list_calls = 0

    def failing_list(limit: int = 20) -> list[dict]:
        nonlocal list_calls
        list_calls += 1
        assert limit == 100
        raise requests.ConnectionError("cloud outage")

    monkeypatch.setattr(printer_service.cloud_client, "get_print_tasks", failing_list)
    saved: list[tuple[str | None, str | None]] = []
    monkeypatch.setattr(
        client,
        "_save_print_job",
        lambda tid, state=None, task=None: saved.append((tid, state)),
    )

    client._reconcile_open_jobs()
    assert list_calls == 1
    assert saved == []
    assert not client._reconcile_lock.locked()

    # Class-level monkeypatch on BambuCloudClient.get_task must trigger fallback.
    monkeypatch.setattr(
        BambuCloudClient,
        "get_task",
        lambda _self, tid: {"id": tid, "status": 2},
    )
    client._reconcile_open_jobs()
    assert list_calls == 1
    assert saved == [("task-1", "FINISH"), ("task-2", "FINISH")]


def test_load_deduction_spools_batches_with_in_query() -> None:
    client = BambuClient()
    sp1 = Spool(id=uuid.uuid4(), filament_id=uuid.uuid4(), total_weight_g=1000.0)
    sp2 = Spool(id=uuid.uuid4(), filament_id=uuid.uuid4(), total_weight_g=1000.0)
    missing_id = uuid.uuid4()
    job = PrintJob(
        title="Multi-color",
        deduction_spools=json.dumps(
            {
                "0:0": str(sp1.id),
                "0:1": str(sp2.id),
                "0:2": str(missing_id),
            }
        ),
    )

    queries: list[str] = []

    class FakeSession:
        def exec(self, stmt: object) -> SimpleNamespace:
            queries.append(str(stmt).lower())
            return SimpleNamespace(all=lambda: [sp1, sp2])

        def get(self, *_args: object, **_kwargs: object) -> object:
            raise AssertionError("should batch-fetch with IN instead of session.get")

    resolved = client._load_deduction_spools(FakeSession(), job)  # type: ignore[arg-type]

    assert len(queries) == 1
    assert "in" in queries[0]
    assert resolved == {(0, 0): sp1, (0, 1): sp2}


def test_resolve_mapping_spools_batches_tag_and_tray_lookups() -> None:
    client = BambuClient()
    client.serial = "SER-MAP"
    printer = Printer(id=uuid.uuid4(), name="P1S", serial="SER-MAP")
    sp1 = Spool(
        id=uuid.uuid4(),
        filament_id=uuid.uuid4(),
        total_weight_g=1000.0,
        tag_uid="TAG-A",
    )
    sp2 = Spool(
        id=uuid.uuid4(),
        filament_id=uuid.uuid4(),
        total_weight_g=1000.0,
        tag_uid="TAG-B",
    )
    client._current_status = {
        "ams": {
            "ams": [
                {
                    "id": 0,
                    "tray": [
                        {"id": 0, "tag_uid": "TAG-A"},
                        {"id": 1, "tag_uid": "TAG-B"},
                    ],
                }
            ]
        }
    }

    queries: list[str] = []

    class FakeSession:
        def exec(self, stmt: object) -> SimpleNamespace:
            sql = str(stmt).lower()
            queries.append(sql)
            if "from printer\n" in sql or "from printer " in sql:
                return SimpleNamespace(first=lambda: printer, all=lambda: [printer])
            if "from spool" in sql and "tag_uid" in sql:
                return SimpleNamespace(all=lambda: [sp1, sp2])
            return SimpleNamespace(first=lambda: None, all=lambda: [])

        def get(self, *_args: object, **_kwargs: object) -> object:
            raise AssertionError("should not call per-slot session.get")

    task = {
        "amsDetailMapping": [
            {"ams": 0, "slot": 0, "weight": 20.0},
            {"ams": 0, "slot": 1, "weight": 15.0},
        ]
    }
    resolved = client._resolve_mapping_spools(FakeSession(), task)  # type: ignore[arg-type]

    assert resolved == {(0, 0): sp1, (0, 1): sp2}
    # 3 batched queries: Printer, Spool WHERE tag_uid IN, PrinterTraySpool.
    assert len(queries) == 3


def test_bambu_cloud_lazy_imports_cloudscraper_and_validates_cover_urls() -> None:
    backend_dir = Path(__file__).resolve().parents[1]
    proc = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "import sys, app.services.bambu_cloud; "
                "assert 'cloudscraper' not in sys.modules"
            ),
        ],
        cwd=backend_dir,
        check=True,
        capture_output=True,
        text=True,
    )
    assert proc.returncode == 0
    assert is_allowed_cover_url("HTTPS://public-cdn.bblmw.com/cover/a.jpg")
    assert not is_allowed_cover_url("https://public-cdn.bblmw.com/cover\x00.jpg")
    assert not is_allowed_cover_url("https://public-cdn.bblmw.com/cover\x7f.jpg")
    assert not is_allowed_cover_url("https://public-cdn.bblmw.com/cover\u00a0.jpg")
