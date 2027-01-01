from unittest.mock import MagicMock

import requests

from app.services import notifications


class _FakeSession:
    def __init__(
        self, tokens: list[str] | None = None, *, error: Exception | None = None
    ):
        self._tokens = tokens or []
        self._error = error
        self.executed: list = []
        self.committed = False

    def __enter__(self) -> "_FakeSession":
        return self

    def __exit__(self, *_args) -> bool:
        return False

    def exec(self, _stmt):
        if self._error is not None:
            raise self._error
        result = MagicMock()
        result.all.return_value = list(self._tokens)
        return result

    def execute(self, stmt) -> None:
        self.executed.append(stmt)

    def commit(self) -> None:
        self.committed = True


def _ok_resp(data: object) -> MagicMock:
    resp = MagicMock()
    resp.raise_for_status.return_value = None
    resp.json.return_value = {"data": data}
    return resp


def test_send_push_to_all_noop_in_demo_mode(monkeypatch) -> None:
    monkeypatch.setattr(notifications.settings, "DEMO_MODE", True)
    post, session_cls = MagicMock(), MagicMock()
    monkeypatch.setattr(notifications.requests, "post", post)
    monkeypatch.setattr(notifications, "Session", session_cls)
    assert notifications.send_push_to_all(title="Hi", body="Body") == 0
    session_cls.assert_not_called()
    post.assert_not_called()


def test_send_push_to_all_handles_db_error_and_empty_tokens(monkeypatch) -> None:
    monkeypatch.setattr(notifications.settings, "DEMO_MODE", False)
    post = MagicMock()
    monkeypatch.setattr(notifications.requests, "post", post)
    monkeypatch.setattr(
        notifications, "Session", lambda _e: _FakeSession(error=RuntimeError("db down"))
    )
    assert notifications.send_push_to_all(title="Hi", body="Body") == 0
    monkeypatch.setattr(notifications, "Session", lambda _e: _FakeSession([]))
    assert notifications.send_push_to_all(title="Hi", body="Body") == 0
    post.assert_not_called()


def test_send_push_to_all_formats_payload_and_chunks_batches(monkeypatch) -> None:
    monkeypatch.setattr(notifications.settings, "DEMO_MODE", False)
    tokens = [f"ExponentPushToken[{i}]" for i in range(notifications.BATCH_SIZE + 5)]
    monkeypatch.setattr(notifications, "Session", lambda _e: _FakeSession(tokens))

    def fake_post(url: str, *, json: list[dict], timeout: int) -> MagicMock:
        assert url == notifications.EXPO_PUSH_URL
        assert timeout == notifications.TIMEOUT_SECONDS
        return _ok_resp([{"status": "ok"} for _ in json])

    post = MagicMock(side_effect=fake_post)
    monkeypatch.setattr(notifications.requests, "post", post)

    assert notifications.send_push_to_all(title="Done", body="Benchy") == len(tokens)
    assert post.call_count == 2
    first, second = [c.kwargs["json"] for c in post.call_args_list]
    assert len(first) == notifications.BATCH_SIZE and len(second) == 5
    assert first[0] == {
        "to": tokens[0],
        "title": "Done",
        "body": "Benchy",
        "sound": "default",
        "channelId": "default",
        "data": {},
    }


def test_send_push_to_all_retries_once_and_isolates_failures(monkeypatch) -> None:
    monkeypatch.setattr(notifications.settings, "DEMO_MODE", False)
    monkeypatch.setattr(notifications, "Session", lambda _e: _FakeSession(["tok-1"]))
    retry_post = MagicMock(
        side_effect=[requests.ConnectionError("blip"), _ok_resp([{"status": "ok"}])]
    )
    monkeypatch.setattr(notifications.requests, "post", retry_post)
    assert notifications.send_push_to_all(title="Done", body="Job") == 1
    assert retry_post.call_count == 2

    tokens = [f"tok-{i}" for i in range(notifications.BATCH_SIZE + 2)]
    monkeypatch.setattr(notifications, "Session", lambda _e: _FakeSession(tokens))
    chunk_post = MagicMock(
        side_effect=[
            requests.Timeout("t1"),
            requests.Timeout("t2"),
            _ok_resp([{"status": "ok"}, {"status": "ok"}]),
        ]
    )
    monkeypatch.setattr(notifications.requests, "post", chunk_post)
    assert notifications.send_push_to_all(title="Done", body="Job") == 2
    assert chunk_post.call_count == 3

    monkeypatch.setattr(notifications, "Session", lambda _e: _FakeSession(["tok-1"]))
    bad_json = MagicMock()
    bad_json.raise_for_status.return_value = None
    bad_json.json.side_effect = ValueError("not json")
    bad_json_post = MagicMock(return_value=bad_json)
    monkeypatch.setattr(notifications.requests, "post", bad_json_post)
    assert notifications.send_push_to_all(title="Done", body="Job") == 0
    assert bad_json_post.call_count == 1


def test_send_push_to_all_prunes_only_unregistered_tokens(monkeypatch) -> None:
    monkeypatch.setattr(notifications.settings, "DEMO_MODE", False)
    sessions: list[_FakeSession] = []

    def make_session(_engine) -> _FakeSession:
        sess = _FakeSession(["tok-ok", "tok-dead", "tok-rate"])
        sessions.append(sess)
        return sess

    monkeypatch.setattr(notifications, "Session", make_session)
    monkeypatch.setattr(
        notifications.requests,
        "post",
        MagicMock(
            return_value=_ok_resp(
                [
                    {"status": "ok"},
                    {"status": "error", "details": {"error": "DeviceNotRegistered"}},
                    {"status": "error", "details": {"error": "MessageRateExceeded"}},
                ]
            )
        ),
    )
    assert notifications.send_push_to_all(title="Done", body="Job") == 1
    assert len(sessions) == 2 and sessions[1].committed is True
    assert list(sessions[1].executed[0].compile().params.values()) == [["tok-dead"]]

    sessions.clear()
    monkeypatch.setattr(
        notifications,
        "Session",
        lambda _e: (sess := _FakeSession(["tok-1"]), sessions.append(sess))[0],
    )
    monkeypatch.setattr(
        notifications.requests,
        "post",
        MagicMock(
            return_value=_ok_resp(
                [{"status": "error", "details": {"error": "MessageTooBig"}}]
            )
        ),
    )
    assert notifications.send_push_to_all(title="Done", body="Job") == 0
    assert len(sessions) == 1


def test_notification_helpers(monkeypatch) -> None:
    send = MagicMock()
    monkeypatch.setattr(notifications, "send_push_to_all", send)
    notifications.notify_print_finished(title="Benchy", failed=False)
    notifications.notify_print_finished(title="Tower", failed=True)
    notifications.notify_spool_loaded(filament="PLA", printer="X1C", spool_id="sp-1")
    assert [c.kwargs for c in send.call_args_list] == [
        {
            "title": "Print finished",
            "body": "Benchy",
            "data": {"type": "print", "status": "finished"},
        },
        {
            "title": "Print failed",
            "body": "Tower",
            "data": {"type": "print", "status": "failed"},
        },
        {
            "title": "Spool loaded",
            "body": "PLA is loaded in X1C",
            "data": {"type": "spool", "spool_id": "sp-1"},
        },
    ]
