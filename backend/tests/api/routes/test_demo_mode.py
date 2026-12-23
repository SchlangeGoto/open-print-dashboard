import uuid

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, col, func, select

from app import crud
from app.api.routes import system
from app.core.config import settings
from app.core.demo_seed import (
    DEMO_FILAMENTS,
    DEMO_PRINTS,
    DEMO_PRINTERS,
    DEMO_SPOOLS,
    seed_demo_data,
)
from app.models import (
    Filament,
    FilamentBarcode,
    Printer,
    PrintJob,
    PrintJobFilamentUsage,
    Spool,
    User,
)

MODELS = settings.API_V1_STR


def _enable_demo(monkeypatch: pytest.MonkeyPatch, db: Session) -> None:
    monkeypatch.setattr(settings, "DEMO_MODE", True)
    seed_demo_data(session=db)
    db.expire_all()


def _demo_headers(client: TestClient) -> tuple[dict[str, str], dict]:
    response = client.post(
        f"{MODELS}/login/access-token",
        data={
            "username": str(settings.DEMO_USER_EMAIL),
            "password": settings.DEMO_USER_PASSWORD,
        },
    )
    assert response.status_code == 200, response.text
    tokens = response.json()
    return {"Authorization": f"Bearer {tokens['access_token']}"}, tokens


def test_seed_demo_data_is_idempotent(db: Session) -> None:
    seed_demo_data(session=db)
    seed_demo_data(session=db)
    db.expire_all()

    demo_serials = [item["serial"] for item in DEMO_PRINTERS]
    users = db.exec(
        select(User).where(User.email == str(settings.DEMO_USER_EMAIL))
    ).all()
    assert len(users) == 1
    assert users[0].is_superuser is True
    assert users[0].is_active is True

    printers = db.exec(
        select(Printer).where(col(Printer.serial).in_(demo_serials))
    ).all()
    assert len(printers) == len(DEMO_PRINTERS)

    assert db.exec(select(func.count()).select_from(Filament)).one() == len(
        DEMO_FILAMENTS
    )
    assert db.exec(select(func.count()).select_from(Spool)).one() == len(DEMO_SPOOLS)
    assert db.exec(select(func.count()).select_from(PrintJob)).one() == len(DEMO_PRINTS)
    assert db.exec(
        select(func.count()).select_from(PrintJobFilamentUsage)
    ).one() == sum(1 for item in DEMO_PRINTS if item["status"] != 4)
    assert db.exec(select(func.count()).select_from(FilamentBarcode)).one() == len(
        DEMO_FILAMENTS
    )

    active = db.exec(select(Spool).where(col(Spool.active).is_(True))).all()
    assert len(active) == len(DEMO_PRINTERS)
    assert {spool.printer_id for spool in active} == {
        printer.id for printer in printers
    }


def test_setup_status_advertises_demo_mode(
    client: TestClient,
    db: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_demo(monkeypatch, db)

    response = client.get(f"{MODELS}/setup/status")
    assert response.status_code == 200, response.text
    assert response.json() == {
        "user_created": True,
        "setup_complete": True,
        "demo_mode": True,
        "demo_email": str(settings.DEMO_USER_EMAIL),
        "demo_password": settings.DEMO_USER_PASSWORD,
    }

    headers, _ = _demo_headers(client)
    progress = client.get(f"{MODELS}/setup/progress", headers=headers)
    assert progress.status_code == 200, progress.text
    assert progress.json()["setup_complete"] is True
    assert progress.json()["bambu_logged_in"] is True
    assert progress.json()["printer_configured"] is True
    assert progress.json()["demo_mode"] is True


def test_demo_mode_auth_flow(
    client: TestClient,
    db: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_demo(monkeypatch, db)
    headers, tokens = _demo_headers(client)

    me = client.get(f"{MODELS}/users/me", headers=headers)
    assert me.status_code == 200, me.text
    assert me.json()["email"] == str(settings.DEMO_USER_EMAIL)
    assert me.json()["is_superuser"] is True

    refreshed = client.post(
        f"{MODELS}/login/refresh",
        json={"refresh_token": tokens["refresh_token"]},
    )
    assert refreshed.status_code == 200, refreshed.text
    refreshed_tokens = refreshed.json()
    assert refreshed_tokens["refresh_token"] != tokens["refresh_token"]
    refreshed_headers = {"Authorization": f"Bearer {refreshed_tokens['access_token']}"}
    assert (
        client.get(f"{MODELS}/users/me", headers=refreshed_headers).status_code == 200
    )

    logged_out = client.post(
        f"{MODELS}/login/logout",
        json={"refresh_token": refreshed_tokens["refresh_token"]},
    )
    assert logged_out.status_code == 200, logged_out.text
    assert logged_out.json() == {"message": "Logged out"}

    rejected = client.post(
        f"{MODELS}/login/refresh",
        json={"refresh_token": refreshed_tokens["refresh_token"]},
    )
    assert rejected.status_code == 401


def test_demo_mode_synthetic_printers_and_print_control(
    client: TestClient,
    db: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.services.printer_service import printer_service

    _enable_demo(monkeypatch, db)
    headers, _ = _demo_headers(client)

    printers = client.get(f"{MODELS}/printers/", headers=headers)
    assert printers.status_code == 200, printers.text
    rows = printers.json()
    assert len(rows) == len(DEMO_PRINTERS)
    by_serial = {row["serial"]: row for row in rows}
    x1c = by_serial["DEMO-X1C-0001"]
    assert x1c["configured"] is True
    assert x1c["online"] is True
    assert x1c["model"] == "Bambu Lab X1 Carbon"
    assert x1c["status"]["gcode_state"] == "RUNNING"
    assert x1c["status"]["mc_percent"] == 47
    assert x1c["status"]["task_id"] == "DEMO-TASK-0001"
    tray_tags = [
        tray["tag_uid"] for unit in x1c["status"]["ams"]["ams"] for tray in unit["tray"]
    ]
    assert "DEADBEEF00000001" in tray_tags
    assert all(row["configured"] and row["online"] for row in rows)

    legacy_status = client.get(f"{MODELS}/printers/status", headers=headers)
    assert legacy_status.status_code == 200, legacy_status.text
    assert legacy_status.json()["connected"] is True

    tasks = client.get(f"{MODELS}/printers/tasks", headers=headers)
    assert tasks.status_code == 200, tasks.text
    assert len(tasks.json()) == len(DEMO_PRINTS)

    serial_tasks = client.get(
        f"{MODELS}/printers/DEMO-X1C-0001/tasks?limit=3", headers=headers
    )
    assert serial_tasks.status_code == 200, serial_tasks.text
    assert serial_tasks.json()
    assert all(task["deviceId"] == "DEMO-X1C-0001" for task in serial_tasks.json())

    firmware = client.get(f"{MODELS}/printers/DEMO-X1C-0001/firmware", headers=headers)
    assert firmware.status_code == 200, firmware.text
    assert firmware.json()["firmware"]

    cloud_account = client.get(f"{MODELS}/printers/cloud/account", headers=headers)
    assert cloud_account.status_code == 200, cloud_account.text
    assert cloud_account.json() == {"logged_in": True, "error": None}

    cloud_status = client.get(f"{MODELS}/printers/cloud/status", headers=headers)
    assert cloud_status.status_code == 200, cloud_status.text
    assert len(cloud_status.json()) == len(DEMO_PRINTERS)

    profile = client.get(f"{MODELS}/bambu/profile", headers=headers)
    assert profile.status_code == 200, profile.text
    assert profile.json()["email"] == str(settings.DEMO_USER_EMAIL)

    projects = client.get(f"{MODELS}/printers/projects", headers=headers)
    assert projects.status_code == 200, projects.text
    assert projects.json() == []
    messages = client.get(f"{MODELS}/printers/messages", headers=headers)
    assert messages.status_code == 200, messages.text
    assert messages.json() == []

    assert printer_service.get_client("DEMO-X1C-0001") is None
    printer_service.configure_and_connect()
    assert printer_service.clients == {}

    for action in ("pause", "resume", "stop"):
        controlled = client.post(
            f"{MODELS}/printers/{x1c['id']}/print/{action}",
            headers=headers,
            json={"task_id": "DEMO-TASK-0001"},
        )
        assert controlled.status_code == 200, controlled.text
        assert action in controlled.json()["message"]

    missing = client.post(
        f"{MODELS}/printers/{uuid.uuid4()}/print/pause",
        headers=headers,
        json={"task_id": "DEMO-TASK-0001"},
    )
    assert missing.status_code == 404


def test_demo_mode_seeded_inventory_and_mobile_crud(
    client: TestClient,
    db: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_demo(monkeypatch, db)
    headers, _ = _demo_headers(client)

    spools = client.get(f"{MODELS}/spools/", headers=headers)
    assert spools.status_code == 200, spools.text
    spool_rows = spools.json()["data"]
    assert len(spool_rows) == len(DEMO_SPOOLS)
    assert sum(1 for spool in spool_rows if spool["active"]) == len(DEMO_PRINTERS)

    active = client.get(f"{MODELS}/spools/active", headers=headers)
    assert active.status_code == 200, active.text
    assert active.json()["active"] is True

    filaments = client.get(f"{MODELS}/filaments/", headers=headers)
    assert filaments.status_code == 200, filaments.text
    filament_rows = filaments.json()["data"]
    assert len(filament_rows) == len(DEMO_FILAMENTS)
    materials = {item["material"] for item in filament_rows}
    assert {"PLA", "PETG", "ABS", "TPU"}.issubset(materials)
    assert all(item["bambu_info_idx"] for item in filament_rows)
    assert all(item["total_remaining_g"] > 0 for item in filament_rows)

    target_filament = next(
        item for item in filament_rows if item["bambu_info_idx"] == "GFA00"
    )
    filament_spools = client.get(
        f"{MODELS}/filaments/{target_filament['id']}/spools", headers=headers
    )
    assert filament_spools.status_code == 200, filament_spools.text
    assert filament_spools.json()["count"] >= 1

    prints = client.get(f"{MODELS}/prints/", headers=headers)
    assert prints.status_code == 200, prints.text
    assert prints.json()["count"] == len(DEMO_PRINTS)
    active_prints = client.get(f"{MODELS}/prints/active", headers=headers)
    assert active_prints.status_code == 200, active_prints.text
    assert active_prints.json()["count"] == 1
    assert active_prints.json()["data"][0]["title"] == "Time Saver Filament Clip"

    printers = client.get(f"{MODELS}/printers/", headers=headers).json()
    x1c_id = next(row["id"] for row in printers if row["serial"] == "DEMO-X1C-0001")

    created = client.post(
        f"{MODELS}/spools/",
        headers=headers,
        json={
            "filament_id": target_filament["id"],
            "total_weight_g": 1000,
            "remaining_g": 800,
            "price_per_kg": 24.99,
            "tag_uid": "DEMO-CRUD-TAG-0001",
        },
    )
    assert created.status_code == 200, created.text
    created_spool = created.json()
    updated = client.put(
        f"{MODELS}/spools/{created_spool['id']}",
        headers=headers,
        json={"remaining_g": 750},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["remaining_g"] == 750

    activated = client.put(
        f"{MODELS}/spools/{created_spool['id']}/activate",
        headers=headers,
        json={"printer_id": x1c_id},
    )
    assert activated.status_code == 200, activated.text
    assert activated.json()["active"] is True

    deleted_spool = client.delete(
        f"{MODELS}/spools/{created_spool['id']}", headers=headers
    )
    assert deleted_spool.status_code == 200, deleted_spool.text

    scanned = client.post(
        f"{MODELS}/spools/scan/barcode",
        headers=headers,
        json={"code": "6975337030164", "request_id": "demo-scan-1"},
    )
    assert scanned.status_code == 200, scanned.text
    assert scanned.json()["found"] is True
    assert scanned.json()["created"] is True

    confirmed = client.post(
        f"{MODELS}/spools/scan/barcode/confirm",
        headers=headers,
        json={
            "code": "6975337032380",
            "request_id": "demo-confirm-1",
            "total_weight_g": 1000,
            "filament": {
                "brand": "Bambu Lab",
                "material": "PLA",
                "series": "PLA Matte",
                "color_name": "Mandarin Orange",
                "color_hex": "#F99963",
                "bambu_info_idx": "GFA01",
                "spool_weight_g": 1000,
            },
        },
    )
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["created"] is True

    new_filament = client.post(
        f"{MODELS}/filaments/",
        headers=headers,
        json={
            "brand": "Bambu Lab",
            "material": "PLA",
            "color_name": "Demo Blue",
            "color_hex": "#3b82f6",
        },
    )
    assert new_filament.status_code == 200, new_filament.text
    filament_id = new_filament.json()["id"]
    renamed = client.put(
        f"{MODELS}/filaments/{filament_id}",
        headers=headers,
        json={"color_name": "Demo Navy"},
    )
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["color_name"] == "Demo Navy"
    deleted_filament = client.delete(
        f"{MODELS}/filaments/{filament_id}", headers=headers
    )
    assert deleted_filament.status_code == 200, deleted_filament.text

    push = client.post(
        f"{MODELS}/push/register",
        headers=headers,
        json={"token": "ExponentPushToken[demo-test]", "platform": "android"},
    )
    assert push.status_code == 200, push.text
    assert push.json()["platform"] == "android"
    unregister = client.post(
        f"{MODELS}/push/unregister",
        headers=headers,
        json={"token": "ExponentPushToken[demo-test]", "platform": "android"},
    )
    assert unregister.status_code == 200, unregister.text
    assert unregister.json() == {"message": "Push token removed"}


def test_demo_mode_safety_guards(
    client: TestClient,
    db: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_demo(monkeypatch, db)
    headers, _ = _demo_headers(client)
    demo_user = client.get(f"{MODELS}/users/me", headers=headers).json()
    demo_user_id = demo_user["id"]

    for method, path, payload in (
        (
            "post",
            "/bambu/login/start",
            {"email": "someone@example.com", "password": "secret"},
        ),
        ("post", "/bambu/login/verify", {"code": "123456"}),
        ("delete", "/bambu/session", None),
        ("post", "/system/update", {"tag": "9.9.9"}),
        ("post", "/setup/skip", None),
        (
            "post",
            "/users/",
            {
                "email": "attacker@example.com",
                "password": "password123",
                "is_superuser": True,
            },
        ),
        ("post", "/utils/test-email/?email_to=victim@example.com", None),
        ("post", f"/password-recovery/{settings.DEMO_USER_EMAIL}", None),
        ("post", f"/password-recovery-html-content/{settings.DEMO_USER_EMAIL}", None),
        (
            "patch",
            "/users/me/password",
            {
                "current_password": settings.DEMO_USER_PASSWORD,
                "new_password": "new-password-123",
            },
        ),
        ("patch", "/users/me", {"email": "changed@example.com"}),
        ("patch", "/users/me", {"full_name": "Vandal"}),
        ("delete", "/users/me", None),
    ):
        response = getattr(client, method)(
            f"{MODELS}{path}",
            headers=headers,
            **({"json": payload} if payload is not None else {}),
        )
        assert response.status_code == 403, f"{method} {path}: {response.text}"
        assert response.json()["detail"] == "Disabled in demo mode"

    for payload in (
        {"is_active": False},
        {"password": "new-password-123"},
        {"is_superuser": False},
        {"email": "changed@example.com"},
        {"email": str(settings.DEMO_USER_EMAIL).upper()},
        {"full_name": "Vandal"},
    ):
        response = client.patch(
            f"{MODELS}/users/{demo_user_id}", headers=headers, json=payload
        )
        assert response.status_code == 403, response.text
        assert response.json()["detail"] == "Disabled in demo mode"

    deleted = client.delete(f"{MODELS}/users/{demo_user_id}", headers=headers)
    assert deleted.status_code == 403, deleted.text
    assert deleted.json()["detail"] == "Disabled in demo mode"

    monkeypatch.setattr(
        system,
        "_latest_release",
        lambda: (_ for _ in ()).throw(AssertionError("outbound release check")),
    )
    update_status = client.get(f"{MODELS}/system/update", headers=headers)
    assert update_status.status_code == 200, update_status.text
    assert update_status.json()["message"] == "Demo mode does not update itself."

    demo_user_after = crud.get_user_by_email(
        session=db, email=str(settings.DEMO_USER_EMAIL)
    )
    assert demo_user_after is not None
    assert demo_user_after.is_active is True
    assert demo_user_after.is_superuser is True


def test_demo_push_does_not_persist_or_send_outbound(
    client: TestClient,
    db: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.models import PushToken
    from app.services import notifications

    _enable_demo(monkeypatch, db)
    headers, _ = _demo_headers(client)
    res = client.post(
        f"{MODELS}/push/register",
        headers=headers,
        json={"token": "ExponentPushToken[visitor-1]", "platform": "ios"},
    )
    assert res.status_code == 200, res.text
    assert db.exec(select(PushToken)).all() == []

    monkeypatch.setattr(
        notifications.requests,
        "post",
        lambda *a, **kw: (_ for _ in ()).throw(AssertionError("outbound push")),
    )
    assert notifications.send_push_to_all(title="Test", body="Demo") == 0


def test_demo_refresh_replay_does_not_revoke_other_visitors(
    client: TestClient,
    db: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from datetime import UTC, datetime, timedelta

    from app.models import RefreshToken

    _enable_demo(monkeypatch, db)
    _, visitor1_tokens = _demo_headers(client)
    visitor2_headers, visitor2_tokens = _demo_headers(client)

    # Rotate visitor 1's refresh token, then age its revoked_at past the grace
    # window and replay the old token. Visitor 2's session must stay alive.
    rotated = client.post(
        f"{MODELS}/login/refresh",
        json={"refresh_token": visitor1_tokens["refresh_token"]},
    )
    assert rotated.status_code == 200, rotated.text
    for row in db.exec(select(RefreshToken)).all():
        if row.revoked_at is not None:
            row.revoked_at = datetime.now(UTC) - timedelta(hours=1)
            db.add(row)
    db.commit()

    replay = client.post(
        f"{MODELS}/login/refresh",
        json={"refresh_token": visitor1_tokens["refresh_token"]},
    )
    assert replay.status_code == 401

    still_ok = client.get(f"{MODELS}/users/me", headers=visitor2_headers)
    assert still_ok.status_code == 200, still_ok.text
    v2_refresh = client.post(
        f"{MODELS}/login/refresh",
        json={"refresh_token": visitor2_tokens["refresh_token"]},
    )
    assert v2_refresh.status_code == 200, v2_refresh.text
