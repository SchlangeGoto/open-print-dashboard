import subprocess
import sys
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import jwt
import pytest
from fastapi import HTTPException
from sqlalchemy import event
from sqlmodel import Session, SQLModel, create_engine, select

from app import crud
from app.api.deps import get_current_user
from app.api.routes import login, setup
from app.core import security
from app.core.config import settings
from app.core.demo_seed import (
    DEMO_PRINTER_STATUSES,
    demo_printer_status,
    demo_printer_statuses,
)
from app.models import (
    AppSetting,
    Filament,
    PairingToken,
    PrintJob,
    PrintJobFilamentUsage,
    RefreshToken,
    RefreshTokenRequest,
    Spool,
    User,
)


def _sqlite_engine() -> Any:
    engine = create_engine("sqlite:///:memory:")
    SQLModel.metadata.create_all(
        engine,
        tables=[
            User.__table__,
            RefreshToken.__table__,
            PairingToken.__table__,
            Filament.__table__,
            Spool.__table__,
            PrintJob.__table__,
            PrintJobFilamentUsage.__table__,
        ],
    )
    return engine


def test_get_filament_stats_batches_queries_and_preserves_unknown_and_empty() -> None:
    engine = _sqlite_engine()
    queries: list[str] = []

    @event.listens_for(engine, "before_cursor_execute")
    def _record_sql(_conn: Any, _cursor: Any, statement: str, *_args: Any) -> None:
        queries.append(statement)

    with Session(engine) as session:
        empty_filament = Filament(
            brand="Bambu Lab",
            material="PLA",
            color_name="Empty",
            color_hex="#111111",
        )
        filament = Filament(
            brand="Bambu Lab",
            material="PLA",
            color_name="Jade White",
            color_hex="#FFFFFF",
        )
        session.add(empty_filament)
        session.add(filament)
        session.flush()

        now = datetime.now(UTC)
        session.add_all(
            [
                Spool(
                    filament_id=filament.id,
                    total_weight_g=1000.0,
                    remaining_g=600.0,
                    remaining_unknown=False,
                    price_per_kg=20.0,
                    created_at=now - timedelta(days=2),
                ),
                Spool(
                    filament_id=filament.id,
                    total_weight_g=1000.0,
                    remaining_g=400.0,
                    remaining_unknown=False,
                    price_per_kg=30.0,
                    created_at=now - timedelta(days=1),
                ),
                Spool(
                    filament_id=filament.id,
                    total_weight_g=1000.0,
                    remaining_g=1000.0,
                    remaining_unknown=True,
                    price_per_kg=None,
                    created_at=now,
                ),
            ]
        )
        job1 = PrintJob(title="Job 1")
        job2 = PrintJob(title="Job 2")
        session.add_all([job1, job2])
        session.flush()
        session.add_all(
            [
                PrintJobFilamentUsage(
                    print_job_id=job1.id,
                    filament_id=filament.id,
                    weight_g=50.5,
                    cost=1.26,
                ),
                PrintJobFilamentUsage(
                    print_job_id=job2.id,
                    filament_id=filament.id,
                    weight_g=49.5,
                    cost=1.25,
                ),
            ]
        )
        empty_filament_id = empty_filament.id
        filament_id = filament.id
        session.commit()

        queries.clear()
        empty_stats = crud.get_filament_stats(
            session=session, filament_id=empty_filament_id
        )
        assert len(queries) == 3
        assert empty_stats.remaining_g == 0.0
        assert empty_stats.total_g == 0.0
        assert empty_stats.used_percent == 0
        assert empty_stats.spool_count == 0
        assert empty_stats.print_count == 0
        assert empty_stats.total_used_g == 0.0
        assert empty_stats.total_cost == 0.0
        assert empty_stats.avg_price_per_kg is None

        queries.clear()
        stats = crud.get_filament_stats(session=session, filament_id=filament_id)
        assert len(queries) == 3
        assert stats.remaining_g == 1000.0
        assert stats.total_g == 2000.0
        assert stats.used_percent == 50.0
        assert stats.spool_count == 3
        assert stats.print_count == 2
        assert stats.total_used_g == 100.0
        assert stats.total_cost == 2.51
        assert stats.avg_price_per_kg == 25.0


def test_bulk_refresh_token_revoke_and_purge_sqlite() -> None:
    engine = _sqlite_engine()
    with Session(engine) as session:
        user = User(
            email="alice@example.com",
            hashed_password="x",
            is_active=True,
            is_superuser=False,
            password_reset_jti="pending",
        )
        other = User(
            email="bob@example.com",
            hashed_password="x",
            is_active=True,
            is_superuser=False,
        )
        session.add_all([user, other])
        session.flush()

        now = datetime.now(UTC)
        old_revoked = now - timedelta(days=login.REFRESH_TOKEN_RETENTION_DAYS + 5)
        recent_revoked = now - timedelta(days=1)

        active_raw = security.generate_refresh_token()
        t_active = RefreshToken(
            user_id=user.id,
            token_hash=security.hash_refresh_token(active_raw),
            expires_at=now + timedelta(days=10),
        )
        t_expired = RefreshToken(
            user_id=user.id,
            token_hash=security.hash_refresh_token("expired"),
            expires_at=now - timedelta(hours=1),
        )
        t_old_revoked = RefreshToken(
            user_id=user.id,
            token_hash=security.hash_refresh_token("old-revoked"),
            expires_at=now + timedelta(days=10),
            revoked_at=old_revoked,
        )
        t_recent_revoked = RefreshToken(
            user_id=user.id,
            token_hash=security.hash_refresh_token("recent-revoked"),
            expires_at=now + timedelta(days=10),
            revoked_at=recent_revoked,
        )
        t_other = RefreshToken(
            user_id=other.id,
            token_hash=security.hash_refresh_token("other-active"),
            expires_at=now + timedelta(days=10),
        )
        session.add_all([t_active, t_expired, t_old_revoked, t_recent_revoked, t_other])
        user_id = user.id
        other_id = other.id
        session.commit()

    # Exercise refresh_access_token (which loads naive expires_at from SQLite
    # and runs bulk _purge_stale_refresh_tokens in the same session).
    with Session(engine) as session:
        rotated = login.refresh_access_token(
            session=session,
            body=RefreshTokenRequest(refresh_token=active_raw),
        )
        assert rotated.refresh_token is not None

        remaining_hashes = {
            row.token_hash
            for row in session.exec(
                select(RefreshToken).where(RefreshToken.user_id == user_id)
            ).all()
        }
        assert security.hash_refresh_token("expired") not in remaining_hashes
        assert security.hash_refresh_token("old-revoked") not in remaining_hashes
        assert security.hash_refresh_token("recent-revoked") in remaining_hashes
        assert security.hash_refresh_token(active_raw) in remaining_hashes
        assert security.hash_refresh_token(rotated.refresh_token) in remaining_hashes

        # Bulk revoke with user passed in must revoke only unrevoked rows for user.
        db_user = session.get(User, user_id)
        assert db_user is not None
        crud.revoke_user_refresh_tokens(session=session, user_id=user_id, user=db_user)
        session.commit()

        user_tokens = session.exec(
            select(RefreshToken).where(RefreshToken.user_id == user_id)
        ).all()
        assert all(tok.revoked_at is not None for tok in user_tokens)
        other_tok = session.exec(
            select(RefreshToken).where(RefreshToken.user_id == other_id)
        ).one()
        assert other_tok.revoked_at is None


def test_fernet_from_is_memoized_by_secret() -> None:
    security._fernet_from.cache_clear()
    first = security._fernet_from("secret-alpha")
    second = security._fernet_from("secret-alpha")
    other = security._fernet_from("secret-beta")
    assert first is second
    assert first is not other


def test_utils_lazy_imports_emails() -> None:
    proc = subprocess.run(
        [
            sys.executable,
            "-c",
            "import sys, app.utils; assert 'emails' not in sys.modules",
        ],
        cwd=Path(__file__).resolve().parents[1],
        check=False,
        capture_output=True,
        text=True,
    )
    assert proc.returncode == 0, proc.stderr


def test_get_current_user_validates_sub_and_iat_without_token_payload() -> None:
    uid = uuid.uuid4()
    user = User(
        id=uid,
        email="alice@example.com",
        hashed_password="x",
        is_active=True,
        is_superuser=False,
        sessions_revoked_at=datetime.now(UTC) - timedelta(minutes=5),
    )

    class _StubSession:
        def get(self, _model: Any, ident: Any) -> Any:
            return user if ident == uid else None

    bad_sub = jwt.encode(
        {
            "sub": 12345,
            "type": "access",
            "exp": datetime.now(UTC) + timedelta(minutes=5),
        },
        settings.SECRET_KEY,
        algorithm=security.ALGORITHM,
    )
    bad_iat_bool = jwt.encode(
        {
            "sub": str(uid),
            "type": "access",
            "iat": True,
            "exp": datetime.now(UTC) + timedelta(minutes=5),
        },
        settings.SECRET_KEY,
        algorithm=security.ALGORITHM,
    )
    missing_iat = jwt.encode(
        {
            "sub": str(uid),
            "type": "access",
            "exp": datetime.now(UTC) + timedelta(minutes=5),
        },
        settings.SECRET_KEY,
        algorithm=security.ALGORITHM,
    )
    out_of_range_iat = jwt.encode(
        {
            "sub": str(uid),
            "type": "access",
            "iat": 1e30,
            "exp": datetime.now(UTC) + timedelta(minutes=5),
        },
        settings.SECRET_KEY,
        algorithm=security.ALGORITHM,
    )
    for token in (bad_sub, bad_iat_bool, missing_iat, out_of_range_iat):
        with pytest.raises(HTTPException) as exc_info:
            get_current_user(session=_StubSession(), token=token)  # type: ignore[arg-type]
        assert exc_info.value.status_code == 401

    valid = security.create_access_token(uid, timedelta(minutes=5))
    assert get_current_user(session=_StubSession(), token=valid) is user  # type: ignore[arg-type]


def test_demo_printer_status_shallow_copies_top_level() -> None:
    serial = next(iter(DEMO_PRINTER_STATUSES))
    status = demo_printer_status(serial)
    status["dev_id"] = "MUTATED"
    assert DEMO_PRINTER_STATUSES[serial]["dev_id"] == serial

    all_statuses = demo_printer_statuses()
    all_statuses[serial]["connected"] = False
    assert DEMO_PRINTER_STATUSES[serial]["connected"] is True

    assert demo_printer_status("UNKNOWN-SERIAL") == {
        "connected": False,
        "status": "no_data",
    }


def test_get_setup_status_short_circuits(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "DEMO_MODE", False)
    calls: list[str] = []

    class _FakeSetupSession:
        def __init__(self, skipped: bool) -> None:
            self._skipped = skipped

        def get(self, model: type[Any], key: str) -> Any:
            calls.append(f"get:{model.__name__}:{key}")
            if model is AppSetting and key == "setup_skipped" and self._skipped:
                return AppSetting(key="setup_skipped", value="true")
            return None

    # 1. No users -> stops after count_users
    monkeypatch.setattr(
        crud, "count_users", lambda **_kw: (calls.append("count_users"), 0)[1]
    )
    monkeypatch.setattr(
        crud,
        "count_printers",
        lambda **_kw: (_ for _ in ()).throw(AssertionError("should not run")),
    )
    monkeypatch.setattr(
        crud,
        "get_cloud_token",
        lambda **_kw: (_ for _ in ()).throw(AssertionError("should not run")),
    )
    res = setup.get_setup_status(session=_FakeSetupSession(skipped=False))  # type: ignore[arg-type]
    assert res.user_created is False
    assert res.setup_complete is False
    assert calls == ["count_users"]

    # 2. User exists + setup skipped -> stops before count_printers / get_cloud_token
    calls.clear()
    monkeypatch.setattr(
        crud, "count_users", lambda **_kw: (calls.append("count_users"), 1)[1]
    )
    res = setup.get_setup_status(session=_FakeSetupSession(skipped=True))  # type: ignore[arg-type]
    assert res.user_created is True
    assert res.setup_complete is True
    assert calls == ["count_users", "get:AppSetting:setup_skipped"]

    # 3. User exists, not skipped, 0 printers -> stops before get_cloud_token
    calls.clear()
    monkeypatch.setattr(
        crud, "count_printers", lambda **_kw: (calls.append("count_printers"), 0)[1]
    )
    res = setup.get_setup_status(session=_FakeSetupSession(skipped=False))  # type: ignore[arg-type]
    assert res.user_created is True
    assert res.setup_complete is False
    assert calls == ["count_users", "get:AppSetting:setup_skipped", "count_printers"]

    # 4. User exists, not skipped, >=1 printer -> checks get_cloud_token (None -> False)
    calls.clear()
    monkeypatch.setattr(
        crud, "count_printers", lambda **_kw: (calls.append("count_printers"), 1)[1]
    )
    monkeypatch.setattr(
        crud,
        "get_cloud_token",
        lambda **_kw: (calls.append("get_cloud_token"), None)[1],
    )
    res = setup.get_setup_status(session=_FakeSetupSession(skipped=False))  # type: ignore[arg-type]
    assert res.user_created is True
    assert res.setup_complete is False
    assert calls == [
        "count_users",
        "get:AppSetting:setup_skipped",
        "count_printers",
        "get_cloud_token",
    ]

    # 5. User exists, not skipped, >=1 printer -> checks get_cloud_token (present -> True)
    calls.clear()
    monkeypatch.setattr(
        crud,
        "get_cloud_token",
        lambda **_kw: (calls.append("get_cloud_token"), "tok")[1],
    )
    res = setup.get_setup_status(session=_FakeSetupSession(skipped=False))  # type: ignore[arg-type]
    assert res.user_created is True
    assert res.setup_complete is True
    assert calls == [
        "count_users",
        "get:AppSetting:setup_skipped",
        "count_printers",
        "get_cloud_token",
    ]
