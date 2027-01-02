"""Synthetic dataset and printer state for the public demo deployment.

Everything here is deterministic and clearly synthetic. ``seed_demo_data`` is
safe to run on every start: each row is looked up by a natural key before it is
created, so restarts never duplicate the demo account, printers, filaments,
spools, print jobs or usage rows.
"""

from datetime import UTC, datetime, timedelta
from typing import Any

from sqlmodel import Session, func, select

from app import crud
from app.core.config import settings
from app.models import (
    Filament,
    FilamentBarcode,
    Printer,
    PrintJob,
    PrintJobFilamentUsage,
    Spool,
    User,
    UserCreate,
)

DEMO_PRINTERS: tuple[dict[str, str], ...] = (
    {
        "serial": "DEMO-X1C-0001",
        "name": "X1 Carbon",
        "model": "Bambu Lab X1 Carbon",
    },
    {
        "serial": "DEMO-P1S-0002",
        "name": "P1S Garage",
        "model": "Bambu Lab P1S",
    },
    {
        "serial": "DEMO-A1M-0003",
        "name": "A1 Mini",
        "model": "Bambu Lab A1 mini",
    },
)

# Filaments include real Bambu catalog preset ids and packaging barcodes so
# the scanner and catalog flows behave like a real instance.
DEMO_FILAMENTS: tuple[dict[str, Any], ...] = (
    {
        "key": "pla-basic-white",
        "brand": "Bambu Lab",
        "material": "PLA",
        "series": "PLA Basic",
        "color_name": "Jade White",
        "color_hex": "#FFFFFF",
        "nozzle_temp_min": 190,
        "nozzle_temp_max": 230,
        "bed_temp": 45,
        "bambu_info_idx": "GFA00",
        "spool_weight_g": 1000,
        "default_price_per_kg": 24.99,
        "barcode": "6975337030164",
    },
    {
        "key": "petg-hf-white",
        "brand": "Bambu Lab",
        "material": "PETG",
        "series": "PETG HF",
        "color_name": "White",
        "color_hex": "#FFFFFF",
        "nozzle_temp_min": 230,
        "nozzle_temp_max": 260,
        "bed_temp": 70,
        "bambu_info_idx": "GFG02",
        "spool_weight_g": 1000,
        "default_price_per_kg": 27.99,
        "barcode": "6975337038207",
    },
    {
        "key": "abs-black",
        "brand": "Bambu Lab",
        "material": "ABS",
        "series": "ABS",
        "color_name": "Black",
        "color_hex": "#000000",
        "nozzle_temp_min": 240,
        "nozzle_temp_max": 270,
        "bed_temp": 90,
        "bambu_info_idx": "GFB00",
        "spool_weight_g": 1000,
        "default_price_per_kg": 26.99,
        "barcode": "6975337030331",
    },
    {
        "key": "pla-matte-red",
        "brand": "Bambu Lab",
        "material": "PLA",
        "series": "PLA Matte",
        "color_name": "Scarlet Red",
        "color_hex": "#DE4343",
        "nozzle_temp_min": 190,
        "nozzle_temp_max": 230,
        "bed_temp": 45,
        "bambu_info_idx": "GFA01",
        "spool_weight_g": 1000,
        "default_price_per_kg": 24.99,
        "barcode": "6975337031376",
    },
    {
        "key": "tpu-black",
        "brand": "Bambu Lab",
        "material": "TPU",
        "series": "TPU 95A",
        "color_name": "Black",
        "color_hex": "#101820",
        "nozzle_temp_min": 200,
        "nozzle_temp_max": 250,
        "bed_temp": 35,
        "bambu_info_idx": "GFU01",
        "spool_weight_g": 1000,
        "default_price_per_kg": 34.99,
        "barcode": "6975337030386",
    },
)

DEMO_SPOOLS: tuple[dict[str, Any], ...] = (
    {
        "tag_uid": "DEADBEEF00000001",
        "filament": "pla-basic-white",
        "barcode": "6975337030164",
        "total_weight_g": 1000,
        "remaining_g": 620,
        "active": True,
        "printer_serial": "DEMO-X1C-0001",
        "price_per_kg": 24.99,
        "purchased_days_ago": 45,
        "last_used_hours_ago": 1,
        "notes": None,
    },
    {
        "tag_uid": "DEADBEEF00000002",
        "filament": "petg-hf-white",
        "barcode": "6975337038207",
        "total_weight_g": 1000,
        "remaining_g": 480,
        "active": True,
        "printer_serial": "DEMO-P1S-0002",
        "price_per_kg": 27.99,
        "purchased_days_ago": 30,
        "last_used_hours_ago": 3,
        "notes": None,
    },
    {
        "tag_uid": "DEADBEEF00000003",
        "filament": "pla-matte-red",
        "barcode": "6975337031376",
        "total_weight_g": 1000,
        "remaining_g": 750,
        "active": True,
        "printer_serial": "DEMO-A1M-0003",
        "price_per_kg": 24.99,
        "purchased_days_ago": 20,
        "last_used_hours_ago": 48,
        "notes": None,
    },
    {
        "tag_uid": "DEADBEEF00000004",
        "filament": "abs-black",
        "barcode": "6975337030331",
        "total_weight_g": 1000,
        "remaining_g": 890,
        "active": False,
        "printer_serial": None,
        "price_per_kg": 26.99,
        "purchased_days_ago": 60,
        "last_used_hours_ago": 120,
        "notes": None,
    },
    {
        "tag_uid": "DEADBEEF00000005",
        "filament": "tpu-black",
        "barcode": "6975337030386",
        "total_weight_g": 1000,
        "remaining_g": 610,
        "active": False,
        "printer_serial": None,
        "price_per_kg": 34.99,
        "purchased_days_ago": 50,
        "last_used_hours_ago": 192,
        "notes": None,
    },
    {
        "tag_uid": "DEADBEEF00000006",
        "filament": "pla-basic-white",
        "barcode": "6975337030164",
        "total_weight_g": 1000,
        "remaining_g": 1000,
        "active": False,
        "printer_serial": None,
        "price_per_kg": 24.99,
        "purchased_days_ago": 10,
        "last_used_hours_ago": None,
        "notes": "Unopened spare",
    },
    {
        "tag_uid": "DEADBEEF00000007",
        "filament": "petg-hf-white",
        "barcode": "6975337038207",
        "total_weight_g": 1000,
        "remaining_g": 820,
        "active": False,
        "printer_serial": None,
        "price_per_kg": 27.99,
        "purchased_days_ago": 25,
        "last_used_hours_ago": 288,
        "notes": None,
    },
    {
        "tag_uid": "DEADBEEF00000008",
        "filament": "pla-matte-red",
        "barcode": "6975337031376",
        "total_weight_g": 1000,
        "remaining_g": 0,
        "active": False,
        "printer_serial": None,
        "price_per_kg": 24.99,
        "purchased_days_ago": 90,
        "last_used_hours_ago": 336,
        "notes": "Empty roll",
    },
)

DEMO_PRINTS: tuple[dict[str, Any], ...] = (
    {
        "task_id": "DEMO-TASK-0001",
        "title": "Time Saver Filament Clip",
        "device_serial": "DEMO-X1C-0001",
        "spool_tag": "DEADBEEF00000001",
        "weight": 12.4,
        "duration_seconds": 1800,
        "status": 4,
        "started_minutes_ago": 47,
    },
    {
        "task_id": "DEMO-TASK-0002",
        "title": "X1C Toolhead Cover",
        "device_serial": "DEMO-X1C-0001",
        "spool_tag": "DEADBEEF00000001",
        "weight": 38.5,
        "duration_seconds": 6420,
        "status": 2,
        "started_hours_ago": 26,
    },
    {
        "task_id": "DEMO-TASK-0003",
        "title": "AMS Feeder Spacer",
        "device_serial": "DEMO-X1C-0001",
        "spool_tag": "DEADBEEF00000001",
        "weight": 4.2,
        "duration_seconds": 960,
        "status": 2,
        "started_hours_ago": 32,
    },
    {
        "task_id": "DEMO-TASK-0004",
        "title": "Gridfinity Bin 2x3",
        "device_serial": "DEMO-P1S-0002",
        "spool_tag": "DEADBEEF00000002",
        "weight": 86.0,
        "duration_seconds": 11820,
        "status": 2,
        "started_hours_ago": 52,
    },
    {
        "task_id": "DEMO-TASK-0005",
        "title": "Spool Holder Arm",
        "device_serial": "DEMO-P1S-0002",
        "spool_tag": "DEADBEEF00000002",
        "weight": 54.3,
        "duration_seconds": 7980,
        "status": 2,
        "started_hours_ago": 76,
    },
    {
        "task_id": "DEMO-TASK-0006",
        "title": "A1 Mini Nozzle Wiper",
        "device_serial": "DEMO-A1M-0003",
        "spool_tag": "DEADBEEF00000003",
        "weight": 3.1,
        "duration_seconds": 780,
        "status": 2,
        "started_hours_ago": 98,
    },
    {
        "task_id": "DEMO-TASK-0007",
        "title": "Camera Mount Bracket",
        "device_serial": "DEMO-X1C-0001",
        "spool_tag": "DEADBEEF00000004",
        "weight": 42.7,
        "duration_seconds": 8640,
        "status": 2,
        "started_hours_ago": 122,
    },
    {
        "task_id": "DEMO-TASK-0008",
        "title": "Planter Pot",
        "device_serial": "DEMO-A1M-0003",
        "spool_tag": "DEADBEEF00000003",
        "weight": 112.5,
        "duration_seconds": 14400,
        "status": 2,
        "started_hours_ago": 146,
    },
    {
        "task_id": "DEMO-TASK-0009",
        "title": "Cable Clip Pack",
        "device_serial": "DEMO-P1S-0002",
        "spool_tag": "DEADBEEF00000007",
        "weight": 18.6,
        "duration_seconds": 3660,
        "status": 2,
        "started_hours_ago": 194,
    },
    {
        "task_id": "DEMO-TASK-0010",
        "title": "Phone Stand",
        "device_serial": "DEMO-X1C-0001",
        "spool_tag": "DEADBEEF00000006",
        "weight": 67.4,
        "duration_seconds": 10920,
        "status": 2,
        "started_hours_ago": 242,
    },
    {
        "task_id": "DEMO-TASK-0011",
        "title": "Vase Mode Cylinder",
        "device_serial": "DEMO-A1M-0003",
        "spool_tag": "DEADBEEF00000003",
        "weight": 95.0,
        "duration_seconds": 12300,
        "status": 2,
        "started_hours_ago": 290,
    },
    {
        "task_id": "DEMO-TASK-0012",
        "title": "Benchy Stress Test",
        "device_serial": "DEMO-X1C-0001",
        "spool_tag": "DEADBEEF00000004",
        "weight": 13.8,
        "duration_seconds": 1980,
        "status": 3,
        "started_hours_ago": 170,
    },
    {
        "task_id": "DEMO-TASK-0013",
        "title": "TPU Gasket",
        "device_serial": "DEMO-P1S-0002",
        "spool_tag": "DEADBEEF00000005",
        "weight": 9.5,
        "duration_seconds": 2400,
        "status": 3,
        "started_hours_ago": 218,
    },
)

_DEMO_FILAMENT_BY_KEY = {item["key"]: item for item in DEMO_FILAMENTS}
_DEMO_SPOOL_BY_TAG = {item["tag_uid"]: item for item in DEMO_SPOOLS}
_DEMO_PRINTER_BY_SERIAL = {item["serial"]: item for item in DEMO_PRINTERS}


def _empty_tray(slot: str) -> dict[str, Any]:
    return {
        "id": slot,
        "tray_type": "",
        "tray_info_idx": "",
        "tag_uid": "0000000000000000",
        "tray_uuid": "00000000000000000000000000000000",
        "tray_color": "00000000",
        "remain": 0,
        "tray_weight": "0",
    }


def _tray_for_spool(spool_tag: str, slot: str) -> dict[str, Any]:
    spool = _DEMO_SPOOL_BY_TAG[spool_tag]
    filament = _DEMO_FILAMENT_BY_KEY[spool["filament"]]
    remain = round(spool["remaining_g"] / spool["total_weight_g"] * 100)
    return {
        "id": slot,
        "tray_type": filament["material"],
        "tray_info_idx": filament["bambu_info_idx"],
        "tag_uid": spool["tag_uid"],
        "tray_uuid": spool["tag_uid"].lower(),
        "tray_color": filament["color_hex"].lstrip("#").upper(),
        "tray_id_name": filament["color_name"],
        "tray_weight": str(int(spool["total_weight_g"])),
        "remain": max(0, min(100, remain)),
        "nozzle_temp_min": filament["nozzle_temp_min"],
        "nozzle_temp_max": filament["nozzle_temp_max"],
    }


def _ams_unit(tray_specs: list[str | None]) -> dict[str, Any]:
    trays = [
        _tray_for_spool(tag, str(slot)) if tag is not None else _empty_tray(str(slot))
        for slot, tag in enumerate(tray_specs)
    ]
    return {
        "id": "0",
        "humidity": "38",
        "temp": "28.5",
        "tray": trays,
    }


DEMO_PRINTER_STATUSES: dict[str, dict[str, Any]] = {
    "DEMO-X1C-0001": {
        "dev_id": "DEMO-X1C-0001",
        "connected": True,
        "gcode_state": "RUNNING",
        "subtask_name": "Time Saver Filament Clip",
        "task_id": "DEMO-TASK-0001",
        "mc_percent": 47,
        "mc_remaining_time": 83,
        "nozzle_temper": 220,
        "nozzle_target_temper": 220,
        "bed_temper": 65,
        "bed_target_temper": 65,
        "cooling_fan_speed": 7,
        "spd_lvl": 2,
        "spd_mag": 100,
        "layer_num": 118,
        "total_layer_num": 250,
        "mc_print_energy": 128,
        "tray_now": "0",
        "ams_status": 0,
        "ams": {
            "ams": [
                _ams_unit(
                    [
                        "DEADBEEF00000001",
                        "DEADBEEF00000004",
                        "DEADBEEF00000006",
                        "DEADBEEF00000007",
                    ]
                )
            ]
        },
    },
    "DEMO-P1S-0002": {
        "dev_id": "DEMO-P1S-0002",
        "connected": True,
        "gcode_state": "IDLE",
        "subtask_name": "",
        "mc_percent": 0,
        "mc_remaining_time": 0,
        "nozzle_temper": 31,
        "nozzle_target_temper": 0,
        "bed_temper": 29,
        "bed_target_temper": 0,
        "cooling_fan_speed": 0,
        "spd_lvl": 2,
        "spd_mag": 100,
        "layer_num": 0,
        "total_layer_num": 0,
        "tray_now": "255",
        "ams_status": 0,
        "ams": {
            "ams": [
                _ams_unit(
                    [
                        "DEADBEEF00000002",
                        "DEADBEEF00000005",
                        "DEADBEEF00000008",
                        None,
                    ]
                )
            ]
        },
    },
    "DEMO-A1M-0003": {
        "dev_id": "DEMO-A1M-0003",
        "connected": True,
        "gcode_state": "IDLE",
        "subtask_name": "",
        "mc_percent": 0,
        "mc_remaining_time": 0,
        "nozzle_temper": 29,
        "nozzle_target_temper": 0,
        "bed_temper": 27,
        "bed_target_temper": 0,
        "cooling_fan_speed": 0,
        "spd_lvl": 2,
        "spd_mag": 100,
        "layer_num": 0,
        "total_layer_num": 0,
        "tray_now": "255",
        "ams_status": 0,
        "ams": {
            "ams": [
                _ams_unit(["DEADBEEF00000003", None, None, None]),
            ]
        },
    },
}


def demo_printer_status(serial: str) -> dict[str, Any]:
    """Return a shallow copy of synthetic printer state (do not mutate nested dicts)."""
    status = DEMO_PRINTER_STATUSES.get(serial)
    if status is None:
        return {"connected": False, "status": "no_data"}
    return dict(status)


def demo_printer_statuses() -> dict[str, dict[str, Any]]:
    """Return shallow copies of all synthetic printer states (do not mutate nested dicts)."""
    return {serial: dict(status) for serial, status in DEMO_PRINTER_STATUSES.items()}


def demo_cloud_devices() -> list[dict[str, Any]]:
    return [
        {
            "dev_id": printer["serial"],
            "name": printer["name"],
            "dev_model_name": printer["model"],
            "online": True,
        }
        for printer in DEMO_PRINTERS
    ]


def demo_firmware() -> dict[str, Any]:
    return {
        "firmware": [
            {"name": "ota", "version": "01.08.04.00"},
            {"name": "ahb", "version": "00.00.05.66"},
            {"name": "esp32", "version": "01.03.01.00"},
            {"name": "ams", "version": "00.00.07.88"},
        ]
    }


def demo_profile() -> dict[str, Any]:
    return {
        "uid": "demo_uid",
        "name": "Demo User",
        "email": str(settings.DEMO_USER_EMAIL),
    }


def demo_cloud_statuses() -> list[dict[str, Any]]:
    return [
        {**demo_printer_status(printer["serial"]), "dev_id": printer["serial"]}
        for printer in DEMO_PRINTERS
    ]


def demo_print_tasks(limit: int | None = None) -> list[dict[str, Any]]:
    now = datetime.now(UTC)
    tasks: list[dict[str, Any]] = []
    for item in DEMO_PRINTS:
        if "started_minutes_ago" in item:
            start = now - timedelta(minutes=item["started_minutes_ago"])
        else:
            start = now - timedelta(hours=item["started_hours_ago"])
        tasks.append(
            {
                "id": item["task_id"],
                "title": item["title"],
                "deviceId": item["device_serial"],
                "weight": item["weight"],
                "cost": round(
                    item["weight"]
                    / 1000
                    * _DEMO_SPOOL_BY_TAG[item["spool_tag"]]["price_per_kg"],
                    2,
                ),
                "duration": item["duration_seconds"],
                "status": item["status"],
                "startTime": start.isoformat(),
                "endTime": (
                    None
                    if item["status"] == 4
                    else (
                        start + timedelta(seconds=item["duration_seconds"])
                    ).isoformat()
                ),
            }
        )
    tasks.sort(key=lambda task: task["startTime"], reverse=True)
    return tasks[:limit] if limit is not None else tasks


def _get_or_create_demo_user(session: Session) -> User:
    email = str(settings.DEMO_USER_EMAIL)
    user = crud.get_user_by_email(session=session, email=email)
    if user:
        return user
    user = crud.create_user(
        session=session,
        user_create=UserCreate(
            email=email,
            password=settings.DEMO_USER_PASSWORD,
            full_name="Demo User",
            is_superuser=True,
            is_active=True,
        ),
    )
    return user


def _get_or_create_demo_printers(session: Session) -> dict[str, Printer]:
    result: dict[str, Printer] = {}
    now = datetime.now(UTC)
    for index, item in enumerate(DEMO_PRINTERS):
        printer = crud.get_printer_by_serial(session=session, serial=item["serial"])
        if printer is None:
            created_at = now - timedelta(days=60 - index * 10)
            printer = Printer(
                name=item["name"],
                serial=item["serial"],
                created_at=created_at,
                updated_at=created_at,
            )
            session.add(printer)
            session.flush()
        result[item["serial"]] = printer
    return result


def _get_or_create_demo_filaments(session: Session) -> dict[str, Filament]:
    result: dict[str, Filament] = {}
    for item in DEMO_FILAMENTS:
        filament = session.exec(
            select(Filament).where(
                Filament.bambu_info_idx == item["bambu_info_idx"],
                func.lower(Filament.color_hex) == item["color_hex"].lower(),
                func.lower(Filament.material) == item["material"].lower(),
                func.lower(Filament.series) == item["series"].lower(),
            )
        ).first()
        if filament is None:
            filament = Filament(
                brand=item["brand"],
                material=item["material"],
                series=item["series"],
                color_name=item["color_name"],
                color_hex=item["color_hex"],
                nozzle_temp_min=item["nozzle_temp_min"],
                nozzle_temp_max=item["nozzle_temp_max"],
                bed_temp=item["bed_temp"],
                bambu_info_idx=item["bambu_info_idx"],
                spool_weight_g=item["spool_weight_g"],
                default_price_per_kg=item["default_price_per_kg"],
            )
            session.add(filament)
            session.flush()
        result[item["key"]] = filament

        existing_barcode = session.exec(
            select(FilamentBarcode).where(FilamentBarcode.code == item["barcode"])
        ).first()
        if existing_barcode is None:
            session.add(FilamentBarcode(code=item["barcode"], filament_id=filament.id))
    session.flush()
    return result


def _get_or_create_demo_spools(
    session: Session,
    printers: dict[str, Printer],
    filaments: dict[str, Filament],
) -> dict[str, Spool]:
    result: dict[str, Spool] = {}
    now = datetime.now(UTC)
    for item in DEMO_SPOOLS:
        spool = session.exec(
            select(Spool).where(Spool.tag_uid == item["tag_uid"])
        ).first()
        if spool is not None:
            result[item["tag_uid"]] = spool
            continue
        purchased_at = now - timedelta(days=item["purchased_days_ago"])
        last_used_at = (
            now - timedelta(hours=item["last_used_hours_ago"])
            if item["last_used_hours_ago"] is not None
            else None
        )
        printer_serial = item["printer_serial"]
        printer = printers.get(printer_serial) if printer_serial else None
        spool = Spool(
            filament_id=filaments[item["filament"]].id,
            printer_id=printer.id if printer else None,
            total_weight_g=item["total_weight_g"],
            remaining_g=item["remaining_g"],
            tag_uid=item["tag_uid"],
            barcode=item["barcode"],
            source="barcode",
            active=item["active"],
            price_per_kg=item["price_per_kg"],
            purchased_at=purchased_at,
            last_used_at=last_used_at,
            notes=item["notes"],
            created_at=purchased_at,
        )
        session.add(spool)
        session.flush()
        result[item["tag_uid"]] = spool
    return result


def _get_or_create_demo_prints(
    session: Session,
    spools: dict[str, Spool],
) -> None:
    now = datetime.now(UTC)
    for item in DEMO_PRINTS:
        existing = session.exec(
            select(PrintJob).where(
                PrintJob.device_id == item["device_serial"],
                PrintJob.bambu_task_id == item["task_id"],
            )
        ).first()
        if existing is not None:
            continue
        if "started_minutes_ago" in item:
            start_time = now - timedelta(minutes=item["started_minutes_ago"])
        else:
            start_time = now - timedelta(hours=item["started_hours_ago"])
        spool = spools[item["spool_tag"]]
        filament_id = spool.filament_id
        estimated_cost = round(
            item["weight"] / 1000 * (spool.price_per_kg or 0),
            2,
        )
        finished_at = (
            None
            if item["status"] == 4
            else start_time + timedelta(seconds=item["duration_seconds"])
        )
        job = PrintJob(
            title=item["title"],
            cover=None,
            weight=item["weight"],
            estimated_cost=estimated_cost,
            duration_seconds=item["duration_seconds"],
            start_time=start_time,
            finished_at=finished_at,
            status=item["status"],
            bambu_task_id=item["task_id"],
            device_id=item["device_serial"],
            created_at=start_time,
            filament_id=filament_id,
            spool_id=spool.id,
        )
        session.add(job)
        session.flush()
        if item["status"] != 4 and filament_id is not None:
            session.add(
                PrintJobFilamentUsage(
                    print_job_id=job.id,
                    filament_id=filament_id,
                    weight_g=item["weight"],
                    cost=estimated_cost,
                )
            )
        session.flush()


def seed_demo_data(session: Session) -> None:
    """Create the demo account and rich synthetic data idempotently."""
    _get_or_create_demo_user(session=session)
    printers = _get_or_create_demo_printers(session=session)
    filaments = _get_or_create_demo_filaments(session=session)
    spools = _get_or_create_demo_spools(
        session=session, printers=printers, filaments=filaments
    )
    _get_or_create_demo_prints(session=session, spools=spools)
    session.commit()
