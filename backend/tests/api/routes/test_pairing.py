import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, select

from app import crud
from app.api.routes.pairing import reset_pairing_rate_limit
from app.core import security
from app.core.config import settings
from app.models import (
    PairingAuditLog,
    PairingToken,
    User,
    UserCreate,
)
from tests.utils.utils import (
    TEST_SUPERUSER_EMAIL,
    random_email,
    random_lower_string,
)


@pytest.fixture(autouse=True)
def _reset_rate_limit() -> None:
    reset_pairing_rate_limit()
    yield
    reset_pairing_rate_limit()


def create_pairing_token(
    client: TestClient, headers: dict[str, str]
) -> dict[str, object]:
    response = client.post(f"{settings.API_V1_STR}/pairing/tokens", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def audit_events(db: Session, token_id: uuid.UUID) -> list[PairingAuditLog]:
    db.expire_all()
    return list(
        db.exec(
            select(PairingAuditLog)
            .where(PairingAuditLog.token_id == token_id)
            .order_by(PairingAuditLog.created_at)
        ).all()
    )


def create_normal_user_session(
    client: TestClient, db: Session
) -> tuple[uuid.UUID, str, dict[str, str]]:
    email = random_email()
    password = random_lower_string()
    user = crud.create_user(
        session=db,
        user_create=UserCreate(email=email, password=password),
    )
    response = client.post(
        f"{settings.API_V1_STR}/login/access-token",
        data={"username": email, "password": password},
    )
    assert response.status_code == 200, response.text
    token = response.json()["access_token"]
    return user.id, password, {"Authorization": f"Bearer {token}"}


def test_create_token_stores_only_hash_and_hides_it(
    client: TestClient,
    superuser_token_headers: dict[str, str],
    db: Session,
) -> None:
    created = create_pairing_token(client, superuser_token_headers)
    raw_token = created["token"]
    assert isinstance(raw_token, str) and raw_token
    assert created["id"]
    assert created["expires_in"] == settings.PAIRING_TOKEN_EXPIRE_SECONDS

    db.expire_all()
    rows = db.exec(select(PairingToken)).all()
    assert len(rows) == 1
    row = rows[0]
    assert row.token_hash == security.hash_pairing_token(raw_token)
    assert raw_token not in row.token_hash
    assert row.consumed_at is None
    assert row.revoked_at is None

    listed = client.get(
        f"{settings.API_V1_STR}/pairing/tokens", headers=superuser_token_headers
    )
    assert listed.status_code == 200
    payload = listed.json()
    assert payload["count"] == 1
    assert payload["data"][0]["id"] == created["id"]
    assert payload["data"][0]["status"] == "active"
    assert "token" not in payload["data"][0]
    assert "token_hash" not in payload["data"][0]
    assert raw_token not in listed.text


def test_redeem_token_issues_rotating_session(
    client: TestClient,
    superuser_token_headers: dict[str, str],
    db: Session,
) -> None:
    created = create_pairing_token(client, superuser_token_headers)
    raw_token = created["token"]
    token_id = uuid.UUID(str(created["id"]))

    response = client.post(
        f"{settings.API_V1_STR}/pairing/redeem",
        json={"token": raw_token},
    )
    assert response.status_code == 200, response.text
    tokens = response.json()
    assert tokens["access_token"]
    assert tokens["refresh_token"]
    assert tokens["expires_in"] == settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60

    db.expire_all()
    row = db.get(PairingToken, token_id)
    assert row is not None
    assert row.consumed_at is not None

    me = client.get(
        f"{settings.API_V1_STR}/users/me",
        headers={"Authorization": f"Bearer {tokens['access_token']}"},
    )
    assert me.status_code == 200
    assert me.json()["email"] == TEST_SUPERUSER_EMAIL

    refreshed = client.post(
        f"{settings.API_V1_STR}/login/refresh",
        json={"refresh_token": tokens["refresh_token"]},
    )
    assert refreshed.status_code == 200, refreshed.text
    rotated = refreshed.json()
    assert rotated["refresh_token"] != tokens["refresh_token"]

    listed = client.get(
        f"{settings.API_V1_STR}/pairing/tokens", headers=superuser_token_headers
    )
    assert listed.json()["data"][0]["status"] == "consumed"

    events = [entry.event for entry in audit_events(db, token_id)]
    assert "pairing.create" in events
    assert "pairing.redeem" in events


def test_consumed_token_cannot_be_replayed(
    client: TestClient,
    superuser_token_headers: dict[str, str],
    db: Session,
) -> None:
    created = create_pairing_token(client, superuser_token_headers)
    raw_token = str(created["token"])
    token_id = uuid.UUID(str(created["id"]))

    first = client.post(
        f"{settings.API_V1_STR}/pairing/redeem", json={"token": raw_token}
    )
    assert first.status_code == 200

    replay = client.post(
        f"{settings.API_V1_STR}/pairing/redeem", json={"token": raw_token}
    )
    assert replay.status_code == 400
    assert replay.json()["detail"] == "Invalid or expired pairing token"
    events = audit_events(db, token_id)
    fails = [entry for entry in events if entry.event == "pairing.fail"]
    assert any(entry.reason == "consumed" for entry in fails)


def test_expired_token_is_rejected_and_audited_once(
    client: TestClient,
    superuser_token_headers: dict[str, str],
    db: Session,
) -> None:
    created = create_pairing_token(client, superuser_token_headers)
    raw_token = str(created["token"])
    token_id = uuid.UUID(str(created["id"]))

    db.expire_all()
    row = db.get(PairingToken, token_id)
    assert row is not None
    row.expires_at = datetime.now(UTC) - timedelta(seconds=5)
    db.add(row)
    db.commit()

    for _ in range(2):
        response = client.post(
            f"{settings.API_V1_STR}/pairing/redeem", json={"token": raw_token}
        )
        assert response.status_code == 400
        assert response.json()["detail"] == "Invalid or expired pairing token"

    events = audit_events(db, token_id)
    expires = [entry for entry in events if entry.event == "pairing.expire"]
    assert len(expires) == 1
    fails = [entry for entry in events if entry.event == "pairing.fail"]
    assert any(entry.reason == "expired" for entry in fails)


def test_revoked_token_cannot_be_redeemed(
    client: TestClient,
    superuser_token_headers: dict[str, str],
    db: Session,
) -> None:
    created = create_pairing_token(client, superuser_token_headers)
    raw_token = str(created["token"])
    token_id = str(created["id"])

    revoked = client.delete(
        f"{settings.API_V1_STR}/pairing/tokens/{token_id}",
        headers=superuser_token_headers,
    )
    assert revoked.status_code == 200, revoked.text

    listed = client.get(
        f"{settings.API_V1_STR}/pairing/tokens", headers=superuser_token_headers
    )
    assert listed.json()["data"][0]["status"] == "revoked"

    response = client.post(
        f"{settings.API_V1_STR}/pairing/redeem", json={"token": raw_token}
    )
    assert response.status_code == 400
    assert response.json()["detail"] == "Invalid or expired pairing token"
    events = audit_events(db, uuid.UUID(token_id))
    assert any(entry.event == "pairing.revoke" for entry in events)
    assert any(
        entry.event == "pairing.fail" and entry.reason == "revoked" for entry in events
    )


def test_invalid_token_returns_uniform_error(client: TestClient, db: Session) -> None:
    response = client.post(
        f"{settings.API_V1_STR}/pairing/redeem",
        json={"token": "definitely-not-a-pairing-token"},
    )
    assert response.status_code == 400
    assert response.json()["detail"] == "Invalid or expired pairing token"
    db.expire_all()
    event = db.exec(
        select(PairingAuditLog).where(
            PairingAuditLog.event == "pairing.fail",
            PairingAuditLog.reason == "invalid",
        )
    ).first()
    assert event is not None


def test_password_change_revokes_pairing_tokens(
    client: TestClient, db: Session
) -> None:
    _user_id, password, headers = create_normal_user_session(client, db)
    created = create_pairing_token(client, headers)
    raw_token = str(created["token"])
    token_id = uuid.UUID(str(created["id"]))

    new_password = random_lower_string()
    updated = client.patch(
        f"{settings.API_V1_STR}/users/me/password",
        headers=headers,
        json={
            "current_password": password,
            "new_password": new_password,
        },
    )
    assert updated.status_code == 200, updated.text

    db.expire_all()
    row = db.get(PairingToken, token_id)
    assert row is not None
    assert row.revoked_at is not None

    redeem = client.post(
        f"{settings.API_V1_STR}/pairing/redeem", json={"token": raw_token}
    )
    assert redeem.status_code == 400
    events = audit_events(db, token_id)
    assert any(entry.event == "pairing.revoke" for entry in events)
    assert any(
        entry.event == "pairing.fail" and entry.reason == "revoked" for entry in events
    )


def test_inactive_user_cannot_redeem(
    client: TestClient,
    superuser_token_headers: dict[str, str],
    db: Session,
) -> None:
    user_id, _password, headers = create_normal_user_session(client, db)
    created = create_pairing_token(client, headers)
    raw_token = str(created["token"])
    token_id = uuid.UUID(str(created["id"]))

    user_row = db.get(User, user_id)
    assert user_row is not None
    user_row.is_active = False
    db.add(user_row)
    db.commit()

    response = client.post(
        f"{settings.API_V1_STR}/pairing/redeem", json={"token": raw_token}
    )
    assert response.status_code == 400
    assert response.json()["detail"] == "Invalid or expired pairing token"
    events = audit_events(db, token_id)
    assert any(
        entry.event == "pairing.fail" and entry.reason == "inactive_user"
        for entry in events
    )


def test_deactivation_revokes_pairing_tokens(
    client: TestClient,
    superuser_token_headers: dict[str, str],
    db: Session,
) -> None:
    user_id, _password, headers = create_normal_user_session(client, db)
    created = create_pairing_token(client, headers)
    raw_token = str(created["token"])
    token_id = uuid.UUID(str(created["id"]))

    deactivated = client.patch(
        f"{settings.API_V1_STR}/users/{user_id}",
        headers=superuser_token_headers,
        json={"is_active": False},
    )
    assert deactivated.status_code == 200, deactivated.text

    db.expire_all()
    row = db.get(PairingToken, token_id)
    assert row is not None
    assert row.revoked_at is not None
    events = audit_events(db, token_id)
    assert any(
        entry.event == "pairing.revoke" and entry.reason == "sessions_revoked"
        for entry in events
    )

    reactivated = client.patch(
        f"{settings.API_V1_STR}/users/{user_id}",
        headers=superuser_token_headers,
        json={"is_active": True},
    )
    assert reactivated.status_code == 200, reactivated.text

    redeem = client.post(
        f"{settings.API_V1_STR}/pairing/redeem", json={"token": raw_token}
    )
    assert redeem.status_code == 400
    assert redeem.json()["detail"] == "Invalid or expired pairing token"
    events = audit_events(db, token_id)
    assert any(
        entry.event == "pairing.fail" and entry.reason == "revoked" for entry in events
    )


def test_non_owner_cannot_revoke_another_users_token(
    client: TestClient,
    superuser_token_headers: dict[str, str],
    db: Session,
) -> None:
    _user_id, _password, headers = create_normal_user_session(client, db)
    created = create_pairing_token(client, superuser_token_headers)
    token_id = str(created["id"])

    response = client.delete(
        f"{settings.API_V1_STR}/pairing/tokens/{token_id}", headers=headers
    )
    assert response.status_code == 403


def test_redeem_is_rate_limited(client: TestClient, db: Session) -> None:
    for _ in range(10):
        response = client.post(
            f"{settings.API_V1_STR}/pairing/redeem",
            json={"token": "wrong-token"},
        )
        assert response.status_code == 400

    blocked = client.post(
        f"{settings.API_V1_STR}/pairing/redeem",
        json={"token": "wrong-token"},
    )
    assert blocked.status_code == 429
    assert blocked.json()["detail"] == "Too many pairing attempts. Try again later."
    db.expire_all()
    event = db.exec(
        select(PairingAuditLog).where(
            PairingAuditLog.event == "pairing.fail",
            PairingAuditLog.reason == "rate_limited",
        )
    ).first()
    assert event is not None


def test_audit_log_never_contains_raw_tokens(
    client: TestClient,
    superuser_token_headers: dict[str, str],
    db: Session,
) -> None:
    created = create_pairing_token(client, superuser_token_headers)
    raw_token = str(created["token"])
    client.post(f"{settings.API_V1_STR}/pairing/redeem", json={"token": raw_token})
    client.post(f"{settings.API_V1_STR}/pairing/redeem", json={"token": raw_token})

    audit = client.get(
        f"{settings.API_V1_STR}/pairing/audit", headers=superuser_token_headers
    )
    assert audit.status_code == 200
    assert raw_token not in audit.text
    events = {entry["event"] for entry in audit.json()["data"]}
    assert {"pairing.create", "pairing.redeem", "pairing.fail"} <= events

    db.expire_all()
    rows = db.exec(select(PairingAuditLog)).all()
    for row in rows:
        assert raw_token not in (row.reason or "")
        assert raw_token not in (row.user_agent or "")
        assert raw_token not in (row.ip_address or "")


def test_pairing_lists_are_isolated_per_user(client: TestClient, db: Session) -> None:
    _user_a, _password_a, headers_a = create_normal_user_session(client, db)
    _user_b, _password_b, headers_b = create_normal_user_session(client, db)
    token_a = create_pairing_token(client, headers_a)
    token_b = create_pairing_token(client, headers_b)

    anonymous = client.post(
        f"{settings.API_V1_STR}/pairing/redeem",
        json={"token": "not-a-real-pairing-token"},
    )
    assert anonymous.status_code == 400

    db.expire_all()
    anonymous_event = db.exec(
        select(PairingAuditLog).where(
            PairingAuditLog.event == "pairing.fail",
            PairingAuditLog.actor_user_id.is_(None),
        )
    ).first()
    assert anonymous_event is not None

    for headers, own_token, other_token in (
        (headers_a, token_a, token_b),
        (headers_b, token_b, token_a),
    ):
        listed = client.get(f"{settings.API_V1_STR}/pairing/tokens", headers=headers)
        assert listed.status_code == 200
        payload = listed.json()
        assert payload["count"] == 1
        assert [item["id"] for item in payload["data"]] == [own_token["id"]]
        assert other_token["id"] not in listed.text

        audit = client.get(f"{settings.API_V1_STR}/pairing/audit", headers=headers)
        assert audit.status_code == 200
        entries = audit.json()["data"]
        assert entries
        assert all(entry["token_id"] == own_token["id"] for entry in entries)
        assert all(entry["event"] != "pairing.fail" for entry in entries)


def test_rate_limit_audit_is_written_once_per_window(
    client: TestClient, db: Session
) -> None:
    for _ in range(10):
        response = client.post(
            f"{settings.API_V1_STR}/pairing/redeem",
            json={"token": "wrong-token"},
        )
        assert response.status_code == 400

    for _ in range(3):
        blocked = client.post(
            f"{settings.API_V1_STR}/pairing/redeem",
            json={"token": "wrong-token"},
        )
        assert blocked.status_code == 429

    db.expire_all()
    rows = db.exec(
        select(PairingAuditLog).where(
            PairingAuditLog.event == "pairing.fail",
            PairingAuditLog.reason == "rate_limited",
        )
    ).all()
    assert len(rows) == 1


def test_revoking_expired_or_consumed_token_keeps_status(
    client: TestClient,
    superuser_token_headers: dict[str, str],
    db: Session,
) -> None:
    expired = create_pairing_token(client, superuser_token_headers)
    expired_id = uuid.UUID(str(expired["id"]))
    db.expire_all()
    row = db.get(PairingToken, expired_id)
    assert row is not None
    row.expires_at = datetime.now(UTC) - timedelta(seconds=5)
    db.add(row)
    db.commit()

    revoked_expired = client.delete(
        f"{settings.API_V1_STR}/pairing/tokens/{expired_id}",
        headers=superuser_token_headers,
    )
    assert revoked_expired.status_code == 200
    db.expire_all()
    row = db.get(PairingToken, expired_id)
    assert row is not None
    assert row.revoked_at is None
    assert not any(
        entry.event == "pairing.revoke" for entry in audit_events(db, expired_id)
    )

    consumed = create_pairing_token(client, superuser_token_headers)
    consumed_id = uuid.UUID(str(consumed["id"]))
    redeem = client.post(
        f"{settings.API_V1_STR}/pairing/redeem",
        json={"token": str(consumed["token"])},
    )
    assert redeem.status_code == 200
    revoked_consumed = client.delete(
        f"{settings.API_V1_STR}/pairing/tokens/{consumed_id}",
        headers=superuser_token_headers,
    )
    assert revoked_consumed.status_code == 200
    db.expire_all()
    row = db.get(PairingToken, consumed_id)
    assert row is not None
    assert row.revoked_at is None
    assert row.consumed_at is not None

    listed = client.get(
        f"{settings.API_V1_STR}/pairing/tokens", headers=superuser_token_headers
    )
    statuses = {item["id"]: item["status"] for item in listed.json()["data"]}
    assert statuses[str(expired_id)] == "expired"
    assert statuses[str(consumed_id)] == "consumed"


def test_refresh_token_reuse_revokes_pairing_tokens(
    client: TestClient,
    db: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    email = random_email()
    password = random_lower_string()
    crud.create_user(
        session=db,
        user_create=UserCreate(email=email, password=password),
    )
    login = client.post(
        f"{settings.API_V1_STR}/login/access-token",
        data={"username": email, "password": password},
    )
    assert login.status_code == 200, login.text
    tokens = login.json()
    headers = {"Authorization": f"Bearer {tokens['access_token']}"}
    created = create_pairing_token(client, headers)
    raw_token = str(created["token"])
    token_id = uuid.UUID(str(created["id"]))

    rotated = client.post(
        f"{settings.API_V1_STR}/login/refresh",
        json={"refresh_token": tokens["refresh_token"]},
    )
    assert rotated.status_code == 200, rotated.text

    monkeypatch.setattr(settings, "REFRESH_TOKEN_REUSE_GRACE_SECONDS", 0)
    reuse = client.post(
        f"{settings.API_V1_STR}/login/refresh",
        json={"refresh_token": tokens["refresh_token"]},
    )
    assert reuse.status_code == 401
    assert "reuse" in reuse.json()["detail"].lower()

    db.expire_all()
    row = db.get(PairingToken, token_id)
    assert row is not None
    assert row.revoked_at is not None
    assert any(
        entry.event == "pairing.revoke" and entry.reason == "sessions_revoked"
        for entry in audit_events(db, token_id)
    )

    redeem = client.post(
        f"{settings.API_V1_STR}/pairing/redeem", json={"token": raw_token}
    )
    assert redeem.status_code == 400


def test_revoke_sessions_skips_already_expired_pairing_tokens(
    client: TestClient, db: Session
) -> None:
    user_id, _password, headers = create_normal_user_session(client, db)
    created = create_pairing_token(client, headers)
    token_id = uuid.UUID(str(created["id"]))
    db.expire_all()
    row = db.get(PairingToken, token_id)
    assert row is not None
    row.expires_at = datetime.now(UTC) - timedelta(seconds=5)
    db.add(row)
    db.commit()

    crud.revoke_user_refresh_tokens(session=db, user_id=user_id)
    db.commit()

    db.expire_all()
    row = db.get(PairingToken, token_id)
    assert row is not None
    assert row.revoked_at is None
    assert not any(
        entry.event == "pairing.revoke" for entry in audit_events(db, token_id)
    )
