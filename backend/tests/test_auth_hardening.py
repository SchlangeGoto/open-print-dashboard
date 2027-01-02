import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import jwt
import pytest
from fastapi import BackgroundTasks, HTTPException
from fastapi.security import OAuth2PasswordRequestForm
from pydantic import ValidationError

from app import crud
from app.api.deps import get_current_user
from app.api.routes import login, users
from app.core import security
from app.core.config import settings
from app.models import (
    NewPassword,
    RefreshToken,
    RefreshTokenRequest,
    UpdatePassword,
    User,
    UserUpdate,
    UserUpdateMe,
)
from app.utils import generate_password_reset_token, render_email_template


@pytest.fixture(autouse=True)
def _reset_recovery_limiter() -> Any:
    login.reset_password_recovery_rate_limit()
    yield
    login.reset_password_recovery_rate_limit()


class _FakeResult:
    def __init__(self, value: Any) -> None:
        self._value = value

    def first(self) -> Any:
        return self._value

    def one(self) -> Any:
        assert self._value is not None
        return self._value

    def all(self) -> list[Any]:
        return self._value if isinstance(self._value, list) else []


class _FakeSession:
    def __init__(
        self,
        exec_results: list[Any] | None = None,
        objects: dict[tuple[type[Any], Any], Any] | None = None,
    ) -> None:
        self._exec_results = list(exec_results or [])
        self._objects = dict(objects or {})
        self.statements: list[Any] = []
        self.added: list[Any] = []
        self.flushed = 0
        self.committed = 0

    def exec(self, statement: Any) -> _FakeResult:
        self.statements.append(statement)
        value = self._exec_results.pop(0) if self._exec_results else None
        return _FakeResult(value)

    def execute(self, statement: Any) -> None:
        self.statements.append(statement)

    def get(self, model: type[Any], ident: Any) -> Any:
        return self._objects.get((model, ident))

    def add(self, obj: Any) -> None:
        self.added.append(obj)

    def delete(self, obj: Any) -> None:
        pass

    def flush(self) -> None:
        self.flushed += 1

    def commit(self) -> None:
        self.committed += 1

    def refresh(self, obj: Any) -> None:
        pass


def _for_update_options(statements: list[Any]) -> list[bool]:
    return [
        bool(stmt.get_execution_options().get("populate_existing"))
        for stmt in statements
        if getattr(stmt, "_for_update_arg", None) is not None
    ]


def _make_user(
    *,
    is_active: bool = True,
    password: str = "old-password-123",
    reset_jti: str | None = "jti-123",
) -> User:
    return User(
        id=uuid.uuid4(),
        email="alice@example.com",
        hashed_password=security.get_password_hash(password),
        is_active=is_active,
        is_superuser=False,
        password_reset_jti=reset_jti,
    )


@pytest.mark.parametrize("field", ["email", "is_active", "is_superuser", "password"])
def test_user_update_rejects_explicit_null_non_nullable_fields(field: str) -> None:
    with pytest.raises(ValidationError, match=f"{field} cannot be null"):
        UserUpdate.model_validate({field: None})


def test_user_update_me_rejects_null_email_and_allows_nullable_full_name() -> None:
    with pytest.raises(ValidationError, match="email cannot be null"):
        UserUpdateMe.model_validate({"email": None})
    assert UserUpdateMe.model_validate({"full_name": None}).full_name is None
    assert UserUpdate.model_validate({"full_name": None}).full_name is None
    assert UserUpdate.model_validate({}).model_fields_set == set()


def test_create_access_token_sets_access_type() -> None:
    user_id = uuid.uuid4()
    token = security.create_access_token(user_id, timedelta(minutes=5))
    payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[security.ALGORITHM])
    assert payload["sub"] == str(user_id)
    assert payload["type"] == "access"


def test_get_current_user_rejects_password_reset_and_non_uuid_sub() -> None:
    class _FailSession:
        def get(self, *_args: Any) -> Any:
            raise AssertionError("session.get must not be called for invalid tokens")

    reset_token = generate_password_reset_token(email="alice@example.com", jti="jti-1")
    bad_type_token = jwt.encode(
        {
            "sub": str(uuid.uuid4()),
            "type": "other",
            "exp": datetime.now(UTC) + timedelta(minutes=5),
        },
        settings.SECRET_KEY,
        algorithm=security.ALGORITHM,
    )
    null_type_token = jwt.encode(
        {
            "sub": str(uuid.uuid4()),
            "type": None,
            "exp": datetime.now(UTC) + timedelta(minutes=5),
        },
        settings.SECRET_KEY,
        algorithm=security.ALGORITHM,
    )
    non_uuid_token = security.create_access_token("not-a-uuid", timedelta(minutes=5))
    for bad_token in (reset_token, bad_type_token, null_type_token, non_uuid_token):
        with pytest.raises(HTTPException) as exc_info:
            get_current_user(session=_FailSession(), token=bad_token)  # type: ignore[arg-type]
        assert exc_info.value.status_code == 401


def test_get_current_user_accepts_legacy_access_token_without_type() -> None:
    user = _make_user()
    legacy_token = jwt.encode(
        {
            "sub": str(user.id),
            "iat": datetime.now(UTC).timestamp(),
            "exp": datetime.now(UTC) + timedelta(minutes=5),
        },
        settings.SECRET_KEY,
        algorithm=security.ALGORITHM,
    )
    session = _FakeSession(objects={(User, user.id): user})
    assert get_current_user(session=session, token=legacy_token) is user  # type: ignore[arg-type]


def test_render_email_template_autoescapes_html() -> None:
    xss = '<script>alert("x")</script>'
    html = render_email_template(
        template_name="reset_password.html",
        context={
            "project_name": xss,
            "username": xss,
            "email": "alice@example.com",
            "valid_hours": 24,
            "link": 'http://localhost:3000/reset-password?token=abc" onclick="evil()',
        },
    )
    assert "<script>" not in html
    assert "&lt;script&gt;" in html
    assert 'onclick="evil()' not in html


def test_auth_for_update_queries_use_populate_existing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = _make_user()
    monkeypatch.setattr(crud, "authenticate", lambda **_kw: user)
    login_session = _FakeSession(exec_results=[user])
    login.login_access_token(
        session=login_session,  # type: ignore[arg-type]
        form_data=OAuth2PasswordRequestForm(
            username=user.email, password="old-password-123"
        ),
    )
    assert _for_update_options(login_session.statements) == [True]
    assert any(getattr(stmt, "is_delete", False) for stmt in login_session.statements)

    stored = RefreshToken(
        id=uuid.uuid4(),
        user_id=user.id,
        token_hash=security.hash_refresh_token("raw-refresh"),
        expires_at=datetime.now(UTC) + timedelta(days=1),
    )
    refresh_session = _FakeSession(exec_results=[stored, user, stored])
    login.refresh_access_token(
        session=refresh_session,  # type: ignore[arg-type]
        body=RefreshTokenRequest(refresh_token="raw-refresh"),
    )
    assert _for_update_options(refresh_session.statements) == [True, True]
    assert any(getattr(stmt, "is_delete", False) for stmt in refresh_session.statements)


def test_reset_password_locks_user_before_checking_jti_and_clears_it() -> None:
    user = _make_user(reset_jti="valid-jti")
    token = generate_password_reset_token(email=user.email, jti="valid-jti")
    session = _FakeSession(
        exec_results=[user, []],
        objects={(User, user.id): user},
    )
    result = login.reset_password(
        session=session,  # type: ignore[arg-type]
        body=NewPassword(token=token, new_password="new-password-123"),
    )
    assert result.message == "Password updated successfully"
    assert _for_update_options(session.statements) == [True]
    assert any(getattr(stmt, "is_update", False) for stmt in session.statements)
    assert user.password_reset_jti is None

    stale_user = _make_user(reset_jti="other-jti")
    stale_session = _FakeSession(exec_results=[stale_user])
    with pytest.raises(HTTPException) as exc_info:
        login.reset_password(
            session=stale_session,  # type: ignore[arg-type]
            body=NewPassword(token=token, new_password="new-password-123"),
        )
    assert exc_info.value.status_code == 400
    assert _for_update_options(stale_session.statements) == [True]


def test_revoke_and_update_password_me_lock_user_and_clear_reset_jti() -> None:
    user = _make_user(reset_jti="stale-jti")
    revoke_session = _FakeSession(exec_results=[[]], objects={(User, user.id): user})
    crud.revoke_user_refresh_tokens(session=revoke_session, user_id=user.id)  # type: ignore[arg-type]
    assert user.password_reset_jti is None
    assert user.sessions_revoked_at is not None
    assert revoke_session.flushed == 1
    assert any(getattr(stmt, "is_update", False) for stmt in revoke_session.statements)

    user2 = _make_user(password="current-pass-1", reset_jti="pending-jti")
    pw_session = _FakeSession(
        exec_results=[user2, []], objects={(User, user2.id): user2}
    )
    users.update_password_me(
        session=pw_session,  # type: ignore[arg-type]
        body=UpdatePassword(
            current_password="current-pass-1", new_password="updated-pass-2"
        ),
        current_user=user2,
    )
    assert _for_update_options(pw_session.statements) == [True]
    assert any(getattr(stmt, "is_update", False) for stmt in pw_session.statements)
    assert user2.password_reset_jti is None
    assert pw_session.committed == 1


def test_recover_password_requires_active_uses_background_tasks_and_rate_limits(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "SMTP_HOST", "smtp.example.com")
    monkeypatch.setattr(settings, "EMAILS_FROM_EMAIL", "noreply@example.com")
    sent: list[dict[str, str]] = []
    monkeypatch.setattr(login, "send_email", lambda **kw: sent.append(kw))
    req = SimpleNamespace(client=SimpleNamespace(host="198.51.100.10"))

    inactive = _make_user(is_active=False, reset_jti=None)
    inactive_session = _FakeSession(exec_results=[inactive])
    bg_inactive = BackgroundTasks()
    login.recover_password(
        email=inactive.email,
        session=inactive_session,  # type: ignore[arg-type]
        request=req,  # type: ignore[arg-type]
        background_tasks=bg_inactive,
    )
    assert _for_update_options(inactive_session.statements) == [True]
    assert inactive.password_reset_jti is None
    assert bg_inactive.tasks == []

    active = _make_user(is_active=True, reset_jti=None)
    active_session = _FakeSession(exec_results=[active])
    bg_active = BackgroundTasks()
    login.recover_password(
        email=active.email,
        session=active_session,  # type: ignore[arg-type]
        request=req,  # type: ignore[arg-type]
        background_tasks=bg_active,
    )
    assert _for_update_options(active_session.statements) == [True]
    assert active.password_reset_jti is not None
    assert sent == []
    assert len(bg_active.tasks) == 1
    assert bg_active.tasks[0].kwargs["email_to"] == active.email

    # Per-email limit (5 total for alice@example.com, case-insensitive; 2 used)
    for _ in range(3):
        login.recover_password(
            email=f"  {active.email.upper()} ",
            session=_FakeSession(exec_results=[active]),  # type: ignore[arg-type]
            request=req,  # type: ignore[arg-type]
            background_tasks=BackgroundTasks(),
        )
    with pytest.raises(HTTPException) as exc_info:
        login.recover_password(
            email=active.email,
            session=_FakeSession(exec_results=[active]),  # type: ignore[arg-type]
            request=SimpleNamespace(client=SimpleNamespace(host="198.51.100.11")),  # type: ignore[arg-type]
            background_tasks=BackgroundTasks(),
        )
    assert exc_info.value.status_code == 429
    assert exc_info.value.headers is not None
    assert exc_info.value.headers["Retry-After"] == "300"

    # Per-IP limit across distinct emails
    login.reset_password_recovery_rate_limit()
    for i in range(login.PASSWORD_RECOVERY_IP_RATE_LIMIT):
        login.recover_password(
            email=f"user{i}@example.com",
            session=_FakeSession(exec_results=[None]),  # type: ignore[arg-type]
            request=req,  # type: ignore[arg-type]
            background_tasks=BackgroundTasks(),
        )
    with pytest.raises(HTTPException) as exc_info:
        login.recover_password(
            email="extra@example.com",
            session=_FakeSession(exec_results=[None]),  # type: ignore[arg-type]
            request=req,  # type: ignore[arg-type]
            background_tasks=BackgroundTasks(),
        )
    assert exc_info.value.status_code == 429
