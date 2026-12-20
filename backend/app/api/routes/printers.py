import logging
import uuid
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from sqlalchemy.exc import IntegrityError
from sqlmodel import Field, SQLModel

from app import crud
from app.api.deps import SessionDep, get_current_user
from app.core.bambu_exceptions import CloudflareError, NotLoggedInError
from app.core.config import settings
from app.core.demo_seed import (
    demo_cloud_devices,
    demo_cloud_statuses,
    demo_firmware,
    demo_print_tasks,
)
from app.models import (
    Message,
    Printer,
    PrinterCreate,
    PrinterPublic,
    PrinterUpdate,
)
from app.services.printer_service import printer_service

logger = logging.getLogger("uvicorn.error")

router = APIRouter(
    prefix="/printers",
    tags=["printers"],
    dependencies=[Depends(get_current_user)],
)


class CloudStatus(SQLModel):
    logged_in: bool
    error: str | None = None


PrintControlAction = Literal["pause", "resume", "stop"]


class PrintControlRequest(SQLModel):
    # The job the user confirmed. A print that started while the
    # confirmation dialog was open must not receive this command.
    task_id: str = Field(min_length=1, max_length=100)


def _cloud_devices() -> list[dict[str, Any]]:
    if settings.DEMO_MODE:
        return demo_cloud_devices()
    try:
        return printer_service.cloud_client.get_devices()
    except NotLoggedInError:
        return []
    except Exception as exc:  # noqa: BLE001
        logger.warning("Could not load cloud printers: %s", exc)
        return []


def _cloud_device(serial: str) -> dict[str, Any] | None:
    for device in _cloud_devices():
        if str(device.get("dev_id")) == serial:
            return device
    return None


def _serialize_printers(
    *,
    printer: Printer | None = None,
    cloud_device: dict[str, Any] | None = None,
    status: dict[str, Any] | None = None,
    statuses: dict[str, dict[str, Any]] | None = None,
) -> PrinterPublic:
    if printer is not None:
        serial = printer.serial
    elif cloud_device is not None:
        serial = str(cloud_device.get("dev_id"))
    else:
        raise ValueError("A printer or cloud device is required")

    status = status or (statuses or {}).get(serial)
    connected = bool(status and status.get("connected"))
    cloud_online = bool(cloud_device and cloud_device.get("online"))
    online = connected or cloud_online

    return PrinterPublic(
        id=printer.id if printer else None,
        name=(
            printer.name
            if printer
            else str(cloud_device.get("name") or serial)
            if cloud_device
            else serial
        ),
        serial=serial,
        model=cloud_device.get("dev_model_name") if cloud_device else None,
        online=online,
        configured=printer is not None,
        status={**status, "dev_id": serial} if status else None,
        created_at=printer.created_at if printer else None,
        updated_at=printer.updated_at if printer else None,
    )


def _serialized_printers(session: SessionDep) -> list[PrinterPublic]:
    local_printers = crud.get_printers(session=session)
    cloud_devices = _cloud_devices()
    cloud_devices_by_serial = {
        str(device.get("dev_id")): device
        for device in cloud_devices
        if device.get("dev_id")
    }
    statuses = printer_service.get_statuses()

    printers: list[PrinterPublic] = []
    seen: set[str] = set()

    for printer in local_printers:
        seen.add(printer.serial)
        printers.append(
            _serialize_printers(
                printer=printer,
                cloud_device=cloud_devices_by_serial.get(printer.serial),
                statuses=statuses,
            )
        )

    for serial, device in cloud_devices_by_serial.items():
        if serial in seen:
            continue
        printers.append(
            _serialize_printers(
                cloud_device=device,
                statuses=statuses,
            )
        )

    return printers


@router.get("/status")
def get_printer_status(session: SessionDep) -> Any:
    """Legacy single-printer status endpoint."""
    printers = crud.get_printers(session=session)
    if not printers:
        return {"connected": False, "status": "no_data"}
    return printer_service.get_status(printers[0].serial)


@router.post("/reconnect", response_model=Message)
def reconnect_printers() -> Any:
    """Reconnect every configured printer."""
    printer_service.reload()
    return Message(message="Printer connections restarted")


@router.get("/tasks")
def get_tasks(limit: int = Query(default=20, ge=1, le=1000)) -> Any:
    if settings.DEMO_MODE:
        return demo_print_tasks(limit)
    return printer_service.cloud_client.get_print_tasks(limit)


@router.get("/cover/{cover_url:path}")
def get_cover(cover_url: str) -> Any:
    if settings.DEMO_MODE:
        # Synthetic tasks have no cover URLs, and the demo must not proxy
        # arbitrary outbound image downloads.
        raise HTTPException(status_code=404, detail="Cover image not found")
    image = printer_service.cloud_client.download_cover_image(cover_url)
    if image is None:
        raise HTTPException(status_code=404, detail="Cover image not found")
    content, media_type = image
    return Response(content=content, media_type=media_type)


@router.get("/cloud/account", response_model=CloudStatus)
def get_cloud_account() -> Any:
    """Report whether the Bambu Cloud account is usable, and why not.

    The printer list deliberately degrades to an empty list when the cloud is
    unreachable. This endpoint lets the UI distinguish "no printers" from
    "not signed in", a Cloudflare block, or a network failure.
    """
    if settings.DEMO_MODE:
        return CloudStatus(logged_in=True)
    try:
        printer_service.cloud_client.get_devices()
    except NotLoggedInError:
        return CloudStatus(logged_in=False, error="not_logged_in")
    except CloudflareError:
        return CloudStatus(logged_in=True, error="cloudflare")
    except Exception as exc:  # noqa: BLE001
        logger.warning("Could not reach Bambu Cloud: %s", exc)
        return CloudStatus(logged_in=True, error="unreachable")
    return CloudStatus(logged_in=True)


@router.get("/cloud/status")
def get_cloud_status() -> Any:
    if settings.DEMO_MODE:
        return demo_cloud_statuses()
    return printer_service.cloud_client.get_cloud_print_status()


@router.get("/projects")
def get_projects() -> Any:
    if settings.DEMO_MODE:
        return []
    return printer_service.cloud_client.get_projects()


@router.get("/projects/{project_id}")
def get_project(project_id: str) -> Any:
    if settings.DEMO_MODE:
        raise HTTPException(status_code=404, detail="Project not found")
    return printer_service.cloud_client.get_project(project_id)


@router.get("/messages")
def get_messages() -> Any:
    if settings.DEMO_MODE:
        return []
    return printer_service.cloud_client.get_messages()


@router.get("/", response_model=list[PrinterPublic])
def get_printers(session: SessionDep) -> Any:
    """List configured printers plus printers found on the Bambu Cloud account.

    Cloud devices that have not been added to the dashboard yet are returned
    with ``configured=false`` and an ``id`` of null so the UI can offer them.
    """
    return _serialized_printers(session)


@router.post("/", response_model=PrinterPublic)
def create_printer(*, session: SessionDep, printer_in: PrinterCreate) -> Any:
    existing = crud.get_printer_by_serial(session=session, serial=printer_in.serial)
    if existing:
        raise HTTPException(
            status_code=409,
            detail="A printer with this serial number is already configured",
        )
    printer = None
    try:
        printer = crud.create_printer(session=session, printer_in=printer_in)
    except IntegrityError:
        # Two concurrent creates can both pass the lookup above; the unique
        # index on serial is the real gate.
        session.rollback()
        raise HTTPException(
            status_code=409,
            detail="A printer with this serial number is already configured",
        )
    printer_service.reload_printer(printer.serial)
    return _serialize_printers(
        printer=printer,
        cloud_device=_cloud_device(printer.serial),
        status=printer_service.get_status(printer.serial),
    )


@router.put("/{printer_id}", response_model=PrinterPublic)
def update_printer(
    *, session: SessionDep, printer_id: uuid.UUID, printer_in: PrinterUpdate
) -> Any:
    printer = crud.get_printer(session=session, printer_id=printer_id)
    if not printer:
        raise HTTPException(status_code=404, detail="Printer not found")

    printer = crud.update_printer(
        session=session, printer=printer, printer_in=printer_in
    )
    printer_service.reload_printer(printer.serial)
    return _serialize_printers(
        printer=printer,
        cloud_device=_cloud_device(printer.serial),
        status=printer_service.get_status(printer.serial),
    )


@router.delete("/{printer_id}", response_model=Message)
def delete_printer(*, session: SessionDep, printer_id: uuid.UUID) -> Any:
    printer = crud.get_printer(session=session, printer_id=printer_id)
    if not printer:
        raise HTTPException(status_code=404, detail="Printer not found")
    serial = printer.serial
    crud.delete_printer(session=session, printer=printer)
    printer_service.reload_printer(serial)
    return Message(message="Printer deleted")


@router.post("/{printer_id}/reconnect", response_model=Message)
def reconnect_printer(*, session: SessionDep, printer_id: uuid.UUID) -> Any:
    printer = crud.get_printer(session=session, printer_id=printer_id)
    if not printer:
        raise HTTPException(status_code=404, detail="Printer not found")
    printer_service.reload_printer(printer.serial)
    return Message(message="Printer connection restarted")


@router.post("/{printer_id}/print/{action}", response_model=Message)
def control_print(
    *,
    session: SessionDep,
    printer_id: uuid.UUID,
    action: PrintControlAction,
    payload: PrintControlRequest,
) -> Any:
    """Pause, resume or cancel the current print on a connected printer."""
    printer = crud.get_printer(session=session, printer_id=printer_id)
    if not printer:
        raise HTTPException(status_code=404, detail="Printer not found")
    if settings.DEMO_MODE:
        # Shared demo: acknowledge the control action without touching Bambu.
        logger.info("Demo mode: print %s acknowledged for %s", action, printer.serial)
        return Message(message=f"Print {action} sent (demo mode)")
    client = printer_service.get_client(printer.serial)
    if client is None or not client.is_configured:
        raise HTTPException(status_code=409, detail="Printer is not connected")

    current = client.current_task_id()
    if current is None or current != payload.task_id:
        # The job the user confirmed is no longer on the printer.
        raise HTTPException(
            status_code=409,
            detail="The printer is no longer on that print",
        )

    handlers = {
        "pause": client.pause_print,
        "resume": client.resume_print,
        "stop": client.stop_print,
    }
    if not handlers[action]():
        raise HTTPException(status_code=503, detail="Could not reach the printer")
    after = client.current_task_id()
    if after is not None and after != payload.task_id:
        # Publish is not atomic with the check. Never undo a stop, but make
        # the rare interleaving visible in the log.
        logger.warning(
            "Task changed from %s to %s while sending %s to %s",
            payload.task_id,
            after,
            action,
            printer.serial,
        )
    logger.info("Print %s sent to %s", action, printer.serial)
    return Message(message=f"Print {action} sent")


@router.get("/{serial}/tasks")
def get_printer_tasks(
    serial: str, limit: int = Query(default=20, ge=1, le=1000)
) -> Any:
    if settings.DEMO_MODE:
        tasks = [task for task in demo_print_tasks() if task["deviceId"] == serial]
        return tasks[:limit]
    return printer_service.cloud_client.get_print_tasks_for_printer(serial, limit)


@router.get("/{serial}/firmware")
def get_printer_firmware(serial: str) -> Any:
    if settings.DEMO_MODE:
        return demo_firmware()
    return printer_service.cloud_client.get_firmware_info(serial)
