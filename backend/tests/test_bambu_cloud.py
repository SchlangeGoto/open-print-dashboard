from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
import requests

from app.core.bambu_exceptions import (
    CloudflareError,
    CodeExpiredError,
    CodeIncorrectError,
    CodeRequiredError,
    NotLoggedInError,
)
from app.services import bambu_cloud
from app.services.bambu_cloud import BambuCloudClient, is_allowed_cover_url


def _resp(
    status: int = 200,
    json_data: dict | None = None,
    text: str = "",
    headers: dict | None = None,
    is_redirect: bool = False,
    chunks: list[bytes] | None = None,
) -> MagicMock:
    r = MagicMock(
        status_code=status, text=text, headers=headers or {}, is_redirect=is_redirect
    )
    r.json.return_value = {} if json_data is None else json_data
    r.raise_for_status.side_effect = (
        requests.HTTPError(f"HTTP {status}") if status >= 400 else None
    )
    r.iter_content.side_effect = lambda **_kw: iter(chunks or [])
    r.__enter__.return_value = r
    r.__exit__.return_value = False
    return r


@pytest.mark.parametrize(
    ("url", "ok"),
    [
        ("https://bblmw.com/c.jpg", True),
        ("https://public-cdn.bambulab.com/p.png", True),
        ("http://CDN.BAMBULAB.COM/p.png", True),
        ("https://sub.bblmw.com/a.webp", True),
        ("file:///etc/passwd", False),
        ("ftp://bblmw.com/c.jpg", False),
        ("javascript:alert(1)", False),
        ("https:///no-host.png", False),
        ("https://evil-bambulab.com/c.jpg", False),
        ("https://bambulab.com.evil.com/c.jpg", False),
        ("https://notbblmw.com/c.jpg", False),
    ],
)
def test_is_allowed_cover_url(url: str, ok: bool) -> None:
    assert is_allowed_cover_url(url) is ok


def test_login_loads_credentials_and_resets_user_id(monkeypatch) -> None:
    client = BambuCloudClient()
    client.user_id = "stale-uid"
    monkeypatch.setattr(
        bambu_cloud,
        "get_cloud_credentials",
        lambda: {"email": "u@example.com", "password": "pw"},
    )
    post = MagicMock(return_value=_resp(json_data={"accessToken": "tok-1"}))
    monkeypatch.setattr(bambu_cloud.requests, "post", post)

    client.login()

    assert client.token == "tok-1" and client.user_id is None
    assert post.call_args.kwargs["json"] == {
        "account": "u@example.com",
        "password": "pw",
    }
    assert post.call_args.kwargs["timeout"] == 30


def test_login_requires_verification_code(monkeypatch) -> None:
    client = BambuCloudClient()
    client.set_credentials("u@example.com", "pw")
    monkeypatch.setattr(
        bambu_cloud.requests,
        "post",
        lambda *_a, **_kw: _resp(json_data={"loginType": "verifyCode"}),
    )
    with pytest.raises(CodeRequiredError):
        client.login()
    assert client.token is None


@pytest.mark.parametrize(
    ("code", "exc"),
    [(1, CodeExpiredError), (2, CodeIncorrectError), (99, requests.HTTPError)],
)
def test_login_maps_code_errors(monkeypatch, code: int, exc: type[Exception]) -> None:
    client = BambuCloudClient()
    client.set_credentials("u@example.com", "pw")
    post = MagicMock(return_value=_resp(status=400, json_data={"code": code}))
    monkeypatch.setattr(bambu_cloud.requests, "post", post)
    with pytest.raises(exc):
        client.login(code="123456")
    assert post.call_args.kwargs["json"]["code"] == "123456"


@pytest.mark.parametrize("retry_ok", [True, False])
def test_login_cloudflare_fallback(monkeypatch, retry_ok: bool) -> None:
    client = BambuCloudClient()
    client.set_credentials("u@example.com", "pw")
    blocked = _resp(status=403, text="Attention Required! Cloudflare")
    monkeypatch.setattr(bambu_cloud.requests, "post", lambda *_a, **_kw: blocked)
    scraper = MagicMock()
    scraper.post.return_value = (
        _resp(json_data={"accessToken": "tok-cf"}) if retry_ok else blocked
    )
    monkeypatch.setattr(bambu_cloud.cloudscraper, "create_scraper", lambda: scraper)

    if retry_ok:
        client.login()
        assert client.token == "tok-cf"
    else:
        with pytest.raises(CloudflareError):
            client.login()
    scraper.post.assert_called_once()
    assert scraper.post.call_args.kwargs["json"] == {
        "account": "u@example.com",
        "password": "pw",
    }
    assert scraper.post.call_args.kwargs["timeout"] == 30


def test_login_skips_cloudscraper_for_non_cloudflare_403(monkeypatch) -> None:
    client = BambuCloudClient()
    client.set_credentials("u@example.com", "pw")
    monkeypatch.setattr(
        bambu_cloud.requests,
        "post",
        lambda *_a, **_kw: _resp(status=403, text="Forbidden"),
    )
    create_scraper = MagicMock()
    monkeypatch.setattr(bambu_cloud.cloudscraper, "create_scraper", create_scraper)
    with pytest.raises(requests.HTTPError):
        client.login()
    create_scraper.assert_not_called()


def test_headers_profile_and_reset_session(monkeypatch) -> None:
    client = BambuCloudClient()
    monkeypatch.setattr(bambu_cloud, "get_cloud_token", lambda: None)
    with pytest.raises(NotLoggedInError):
        client._headers()

    monkeypatch.setattr(bambu_cloud, "get_cloud_token", lambda: "stored-tok")
    assert client._headers() == {"Authorization": "Bearer stored-tok"}

    client.set_credentials("u@example.com", "pw")
    monkeypatch.setattr(
        bambu_cloud.requests,
        "get",
        lambda *_a, **_kw: _resp(json_data={"uid": "u-9", "name": "Alice"}),
    )
    assert client.get_user_profile() == {"uid": "u-9", "name": "Alice"}
    assert client.user_id == "u-9"

    client.reset_session()
    assert (client.email, client.password, client.token, client.user_id) == (
        None,
        None,
        None,
        None,
    )


def test_task_filament_firmware_and_rename_helpers(monkeypatch) -> None:
    client = BambuCloudClient()
    client.token = "tok"
    monkeypatch.setattr(
        client,
        "get_print_tasks",
        lambda limit=20: [
            {"id": 1, "deviceId": "X"},
            {"id": 2, "deviceId": "S1"},
            {"id": 3, "deviceId": "S1"},
        ],
    )
    assert [t["id"] for t in client.get_print_tasks_for_printer("S1")] == [2, 3]
    assert client.get_latest_task_for_printer("S1") == {"id": 2, "deviceId": "S1"}
    assert client.get_latest_task_for_printer("NONE") is None

    monkeypatch.setattr(
        client,
        "get_slicer_settings",
        lambda: {"filament": {"public": [{"id": "p"}], "private": [{"id": "u"}]}},
    )
    assert client.get_filament_profiles() == [{"id": "p"}, {"id": "u"}]

    monkeypatch.setattr(
        bambu_cloud.requests,
        "get",
        lambda *_a, **_kw: _resp(json_data={"devices": [{"ver": "1.2"}]}),
    )
    assert client.get_firmware_info("D1") == {"ver": "1.2"}
    monkeypatch.setattr(
        bambu_cloud.requests, "get", lambda *_a, **_kw: _resp(json_data={"devices": []})
    )
    assert client.get_firmware_info("D1") == {}

    monkeypatch.setattr(
        bambu_cloud.requests,
        "patch",
        lambda *_a, **_kw: _resp(json_data={"message": "success"}),
    )
    assert client.rename_device("D1", "Lab") is True
    monkeypatch.setattr(
        bambu_cloud.requests,
        "patch",
        lambda *_a, **_kw: _resp(json_data={"message": "error"}),
    )
    assert client.rename_device("D1", "Lab") is False


def test_is_token_valid_cases(monkeypatch) -> None:
    client = BambuCloudClient()
    monkeypatch.setattr(bambu_cloud, "get_cloud_token", lambda: None)
    get = MagicMock()
    monkeypatch.setattr(bambu_cloud.requests, "get", get)
    assert client.is_token_valid() is False
    get.assert_not_called()

    client.token = "tok"
    get.return_value = SimpleNamespace(status_code=200)
    assert client.is_token_valid() is True
    get.return_value = SimpleNamespace(status_code=401)
    assert client.is_token_valid() is False
    get.side_effect = requests.ConnectionError("boom")
    assert client.is_token_valid() is False


def test_download_cover_image_valid_and_octet_stream(monkeypatch) -> None:
    client = BambuCloudClient()
    get = MagicMock(
        return_value=_resp(headers={"Content-Type": "image/png"}, chunks=[b"ab", b"cd"])
    )
    monkeypatch.setattr(bambu_cloud.requests, "get", get)
    assert client.download_cover_image("https://bblmw.com/a.png") == (
        b"abcd",
        "image/png",
    )
    assert get.call_args.kwargs["allow_redirects"] is False
    assert get.call_args.kwargs["stream"] is True

    get.return_value = _resp(
        headers={"Content-Type": "application/octet-stream"}, chunks=[b"xyz"]
    )
    assert client.download_cover_image("https://bblmw.com/a.bin") == (
        b"xyz",
        "image/jpeg",
    )


@pytest.mark.parametrize(
    ("url", "kwargs"),
    [
        ("https://evil.example/a.png", None),
        (
            "https://bblmw.com/redir",
            {
                "status": 302,
                "is_redirect": True,
                "headers": {"Content-Type": "image/png"},
            },
        ),
        (
            "https://bblmw.com/html",
            {"headers": {"Content-Type": "text/html"}, "chunks": [b"<html>"]},
        ),
        (
            "https://bblmw.com/empty",
            {"headers": {"Content-Type": "image/png"}, "chunks": []},
        ),
    ],
)
def test_download_cover_image_rejects_bad_responses(
    monkeypatch, url: str, kwargs: dict | None
) -> None:
    client = BambuCloudClient()
    get = MagicMock()
    if kwargs is not None:
        get.return_value = _resp(**kwargs)
    monkeypatch.setattr(bambu_cloud.requests, "get", get)
    assert client.download_cover_image(url) is None
    if kwargs is None:
        get.assert_not_called()


def test_download_cover_image_enforces_size_limit(monkeypatch) -> None:
    client = BambuCloudClient()
    monkeypatch.setattr(bambu_cloud, "MAX_COVER_BYTES", 8)
    monkeypatch.setattr(
        bambu_cloud.requests,
        "get",
        lambda *_a, **_kw: _resp(
            headers={"Content-Type": "image/png"}, chunks=[b"1234", b"5678"]
        ),
    )
    assert client.download_cover_image("https://bblmw.com/ok.png") == (
        b"12345678",
        "image/png",
    )

    monkeypatch.setattr(
        bambu_cloud.requests,
        "get",
        lambda *_a, **_kw: _resp(
            headers={"Content-Type": "image/png"}, chunks=[b"12345", b"6789"]
        ),
    )
    assert client.download_cover_image("https://bblmw.com/big.png") is None


def test_download_cover_image_handles_request_error(monkeypatch) -> None:
    client = BambuCloudClient()
    monkeypatch.setattr(
        bambu_cloud.requests, "get", MagicMock(side_effect=requests.Timeout("slow"))
    )
    assert client.download_cover_image("https://bblmw.com/slow.png") is None
