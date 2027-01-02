import json
import logging
import threading
import time
import uuid
from collections import OrderedDict
from datetime import UTC, datetime, timedelta
from typing import Any

import paho.mqtt.client as mqtt
from sqlalchemy import delete, func, or_, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlmodel import Session, col, desc, select

from app.core.commands import GET_VERSION, PAUSE, PUSH_ALL, RESUME, START_PUSH, STOP
from app.core.db import engine
from app.models import (
    Filament,
    Printer,
    PrinterTraySpool,
    PrintJob,
    PrintJobFilamentUsage,
    PrintJobSlotClaim,
    Spool,
)
from app.services.bambu_catalog import BAMBU_COLOR_NAMES, catalog_series_for
from app.services.bambu_cloud import BambuCloudClient
from app.services.notifications import notify_print_finished

logger = logging.getLogger("uvicorn.error")

WATCHDOG_TIMER = 60
# The account task list lags the printer briefly around a finish.
TASK_LOOKUP_RETRIES = 3
TASK_LOOKUP_DELAY = 1.0
# A deferred finish is retried on the next reports/reconcile passes.
MAX_FINISH_ATTEMPTS = 3
RECONCILE_INTERVAL = 300
# A weekend outage must not drop deductions; the recorded spool map
# keeps the retry safe.
DEDUCTION_RETRY_HOURS = 168
STALE_OPEN_JOB_HOURS = 24
_UNSET = object()
_AmsSignature = tuple[tuple[tuple[Any, ...], ...], tuple[Any, ...] | None, Any]


def parse_task_datetime(value: Any) -> datetime | None:
    """Parse a Bambu task timestamp into an aware UTC datetime.

    The cloud task API mixes ISO strings and epoch numbers. Assigning either
    to a ``datetime`` column directly fails at the database bind, which rolls
    back both the print job and the filament deduction.
    """
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=UTC)
    if isinstance(value, (int, float)):
        seconds = value / 1000 if value > 1_000_000_000_000 else value
        if seconds <= 0:
            # Bambu sometimes reports 0 for "no timestamp"; that is not 1970.
            return None
        try:
            return datetime.fromtimestamp(seconds, tz=UTC)
        except (OSError, OverflowError, ValueError):
            return None
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        try:
            parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
        except ValueError:
            return None
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)
    return None


class WatchdogThread(threading.Thread):
    def __init__(self, client: "BambuClient"):
        super().__init__()
        self._client = client
        self._watchdog_fired = False
        self._stop_event = threading.Event()
        self._last_received_data = time.time()
        self._last_reconcile = 0.0
        self.daemon = True

    def stop(self) -> None:
        self._stop_event.set()

    def received_data(self) -> None:
        self._last_received_data = time.time()

    def run(self) -> None:
        self.name = "Bambu-Watchdog"
        logger.debug("Watchdog thread started")

        while not self._stop_event.is_set():
            interval = time.time() - self._last_received_data
            wait_time = max(1, WATCHDOG_TIMER - interval)

            if self._stop_event.wait(wait_time):
                break

            interval = time.time() - self._last_received_data
            if not self._watchdog_fired and interval > WATCHDOG_TIMER:
                logger.warning(f"Watchdog fired — no data for {int(interval)}s")
                self._watchdog_fired = True
                self._client._publish(START_PUSH)
            elif interval < WATCHDOG_TIMER:
                self._watchdog_fired = False

            if time.time() - self._last_reconcile >= RECONCILE_INTERVAL:
                self._last_reconcile = time.time()
                threading.Thread(
                    target=self._client._reconcile_open_jobs, daemon=True
                ).start()

        logger.debug("Watchdog thread exited")


class MqttThread(threading.Thread):
    def __init__(self, client: "BambuClient"):
        super().__init__()
        self._client = client
        self._stop_event = threading.Event()
        self.daemon = True

    def stop(self) -> None:
        self._stop_event.set()

    def run(self) -> None:
        self.name = "Bambu-MQTT"
        last_exception = ""

        while not self._stop_event.is_set():
            try:
                logger.debug(f"Connecting to {self._client.host}:{self._client.port}")
                self._client.client.connect(
                    self._client.host,
                    self._client.port,
                    keepalive=self._client.keepalive,
                )
                last_exception = ""
                self._client.client.loop_forever()
                logger.debug("loop_forever exited cleanly")
                if self._client._auth_error:
                    # Re-login is attempted from the persisted credentials in
                    # _on_connect. Do not hammer the broker with the same stale
                    # token.
                    logger.warning(
                        "MQTT authentication failed — waiting for a re-login"
                    )
                    break
                break

            except TimeoutError as e:
                if last_exception != "TimeoutError":
                    logger.debug(f"TimeoutError: {e} — retrying in 5s")
                last_exception = "TimeoutError"
            except ConnectionRefusedError as e:
                if last_exception != "ConnectionRefusedError":
                    logger.debug(f"ConnectionRefused: {e} — retrying in 5s")
                last_exception = "ConnectionRefusedError"
            except ConnectionError as e:
                if last_exception != "ConnectionError":
                    logger.debug(f"ConnectionError: {e} — retrying in 5s")
                last_exception = "ConnectionError"
            except OSError as e:
                if e.errno == 113:
                    if last_exception != "OSError113":
                        logger.debug("Host unreachable — retrying in 5s")
                    last_exception = "OSError113"
                else:
                    logger.error(f"OSError: {e}")
            except Exception as e:
                logger.error(f"Unexpected MQTT error: {type(e)} {e}")

            if self._stop_event.wait(5):
                break

            try:
                self._client.client.disconnect()
            except Exception:
                pass


class BambuClient:
    def __init__(self) -> None:
        self.host: str | None = None
        self.port = 8883
        self.serial: str | None = None
        self.username: str | None = None
        self.password: str | None = None
        self.keepalive = 60

        self._client_id = f"open-print-{uuid.uuid4()}"
        self._connected = False
        self._auth_error = False
        self._reauth_started = False
        self._reauth_required = False
        self._last_seen: float | None = None
        self._status_lock = threading.Lock()
        self._current_status: dict = {}
        self._run_epoch = 0
        self._ams_signature: _AmsSignature | None = None
        self._ams_dirty = False
        self._last_ams_sync = 0.0
        self._ams_failures = 0
        self._ams_retry_after = 0.0
        self._ams_lock = threading.Lock()
        # A finish whose AMS mapping cannot be resolved yet is retried once
        # the first report has populated the tray tags.
        self._reconcile_on_ams = False
        # Task ids observed via a start event. If the start row insert was
        # lost, a later finish may recover it; a finish with no observation
        # is an old print (or a user-deleted record) and must be ignored.
        self._started_tasks: OrderedDict[str, float] = OrderedDict()
        self._started_lock = threading.Lock()
        self._reconcile_lock = threading.Lock()
        self._stale_job_counts: dict[str, int] = {}

        self.client: mqtt.Client | None = None
        self._mqtt_thread: MqttThread | None = None
        self._watchdog: WatchdogThread | None = None

    @property
    def is_configured(self) -> bool:
        return bool(self.host and self.serial and self.username and self.password)

    def configure(
        self,
        host: str | None,
        serial: str | None,
        *,
        username: str | None = None,
        password: str | None = None,
        port: int = 8883,
    ) -> None:
        """Set the Bambu Cloud MQTT parameters and reset the cached status.

        The client connects to Bambu's cloud MQTT broker with the account's
        ``u_<uid>`` username and access token. Local/LAN MQTT is retired.
        """
        self.host = host
        self.port = port
        self.serial = serial
        self.username = username
        self.password = password
        self._connected = False
        self._auth_error = False
        self._reauth_started = False
        self._reauth_required = False
        self._last_seen = None
        with self._status_lock:
            self._current_status = {}
            self._run_epoch += 1
            self._ams_signature = None
            self._ams_dirty = False
            self._last_ams_sync = 0.0
            self._ams_failures = 0
            self._ams_retry_after = 0.0
        self._reconcile_on_ams = False

    def connect(self) -> None:
        """Set up the MQTT client and start the background thread."""
        if not self.is_configured:
            logger.info("Printer is not configured yet — skipping MQTT connection")
            return

        self.client = mqtt.Client(
            client_id=self._client_id,
            protocol=mqtt.MQTTv311,
            clean_session=True,
            callback_api_version=mqtt.CallbackAPIVersion.VERSION2,
        )

        # Bambu's broker uses a publicly trusted certificate.
        self.client.tls_set()
        self.client.username_pw_set(self.username, password=self.password)
        self.client.reconnect_delay_set(min_delay=5, max_delay=120)

        self.client.on_connect = self._on_connect
        self.client.on_disconnect = self._on_disconnect
        self.client.on_message = self._on_message

        self._last_seen = time.monotonic()
        self._mqtt_thread = MqttThread(self)
        self._mqtt_thread.start()
        logger.info("MQTT thread started for %s", self.host)

    def disconnect(self) -> None:
        """Stop all threads and disconnect cleanly."""
        if self._mqtt_thread:
            self._mqtt_thread.stop()

        # Stop paho's network loop before joining. Otherwise the thread is
        # parked in loop_forever() and join() burns its full timeout.
        if self.client:
            try:
                self.client.disconnect()
                self.client.loop_stop()
            except Exception as e:
                logger.debug(f"Error during disconnect: {e}")

        if self._mqtt_thread:
            self._mqtt_thread.join(timeout=5)
            self._mqtt_thread = None

        if self._watchdog:
            self._watchdog.stop()
            self._watchdog.join(timeout=5)
            self._watchdog = None

        self.client = None
        self._connected = False
        logger.info("Disconnected from printer")

    def _on_connect(
        self, client, userdata, flags, reason_code, properties=None
    ) -> None:
        code = getattr(reason_code, "value", reason_code)
        if code == 0:
            logger.info("Connected to the Bambu Cloud MQTT broker at %s", self.host)
            self._connected = True
            self._auth_error = False
            self._reauth_required = False
            self._last_seen = time.monotonic()
            client.subscribe(f"device/{self.serial}/report")
            self._publish(GET_VERSION)
            self._publish(PUSH_ALL)
            # Close jobs that finished while the backend was offline; the
            # live report may only show their final state, not the edge.
            threading.Thread(target=self._reconcile_open_jobs, daemon=True).start()
        else:
            codes = {
                1: "wrong protocol",
                2: "invalid client id",
                3: "server unavailable",
                4: "bad credentials",
                5: "not authorised",
            }
            self._connected = False
            self._auth_error = code in (4, 5)
            logger.error(
                "MQTT connection failed: %s",
                codes.get(code, code),
            )
            if self._auth_error:
                # Try the persisted Bambu credentials once; if that fails,
                # stay offline and ask for a manual sign-in.
                self._start_reauth()
                if self.client is not None:
                    self.client.disconnect()

    def _start_reauth(self) -> None:
        if self._reauth_started:
            return
        self._reauth_started = True
        threading.Thread(target=self._reauth, daemon=True).start()

    def _reauth(self) -> None:
        from app.services.printer_service import printer_service

        if not printer_service.reauthenticate():
            self._reauth_required = True
            logger.error("Bambu Cloud re-login failed; sign in again from Settings")

    def _on_disconnect(
        self,
        client,
        userdata,
        disconnect_flags,
        reason_code,
        properties=None,
    ) -> None:
        self._connected = False
        code = getattr(reason_code, "value", reason_code)
        if code in (4, 5):
            self._auth_error = True
            self._start_reauth()
            try:
                # Stop the reconnect loop so the MqttThread can back off.
                client.disconnect()
            except Exception:
                pass
        if self._watchdog:
            self._watchdog.stop()
            self._watchdog.join(timeout=5)
            self._watchdog = None

        if code == 0:
            logger.info("Disconnected cleanly")
        else:
            logger.warning(f"Disconnected unexpectedly (reason={code})")

    def _on_message(self, client, userdata, message) -> None:
        try:
            if self.client is None:
                return
            data = json.loads(message.payload)
            self._last_seen = time.monotonic()
            self._connected = True

            # Start the watchdog on the first report, not on broker connect.
            # With a cloud connection the broker can stay connected while the
            # printer is offline; starting here avoids pointless START_PUSH
            # traffic in that state.
            if self._watchdog is None:
                self._watchdog = WatchdogThread(self)
                self._watchdog.start()
            else:
                self._watchdog.received_data()

            if data.get("print"):
                self._handle_print_update(data["print"])
            elif data.get("info"):
                self._handle_info_update(data["info"])
            elif data.get("event"):
                self._handle_event(data["event"])
            else:
                # unknown top-level key — log and merge anyway
                logger.debug(f"Unknown message keys: {list(data.keys())}")
                with self._status_lock:
                    self._current_status = {**self._current_status, **data}

        except Exception as e:
            logger.error(f"Error processing message: {e}")

    @staticmethod
    def _task_id_from_status(status: dict) -> str | None:
        task_id = status.get("task_id")
        # "0" is what the printer reports for an SD-card print without a cloud
        # task; treat it as unknown so the caller falls back to the account
        # task list.
        if task_id in (None, "", 0, "0"):
            return None
        return str(task_id)

    def _ams_snapshot(self) -> tuple[dict | None, Any, Any]:
        with self._status_lock:
            status = self._current_status
            return (
                status.get("ams"),
                status.get("vt_tray"),
                status.get("tray_now"),
            )

    def _is_run_still_active(self, task_id: str | None, run_epoch: int | None) -> bool:
        if run_epoch is None:
            return True
        with self._status_lock:
            if self._run_epoch != run_epoch:
                return False
            state = self._current_status.get("gcode_state")
            current_task = self._task_id_from_status(self._current_status)
        if state != "RUNNING":
            return False
        if (
            task_id is not None
            and current_task is not None
            and str(task_id) != current_task
        ):
            return False
        return True

    def _ams_signature_for(
        self,
        ams: dict,
        *,
        vt_tray: Any = _UNSET,
        tray_now: Any = _UNSET,
    ) -> _AmsSignature:
        """Signature of tray identity and usage, ignoring sensor values.

        The raw AMS blob carries per-unit temperature and humidity, so it
        changes on nearly every report. Identity, preset and remaining weight
        are what a sync actually depends on.
        """
        if vt_tray is _UNSET or tray_now is _UNSET:
            with self._status_lock:
                if vt_tray is _UNSET:
                    vt_tray = self._current_status.get("vt_tray")
                if tray_now is _UNSET:
                    tray_now = self._current_status.get("tray_now")
        trays = tuple(
            (
                unit.get("id"),
                tray.get("id"),
                tray.get("tag_uid"),
                tray.get("remain"),
                tray.get("tray_info_idx"),
                tray.get("tray_type"),
            )
            for unit in ams.get("ams", [])
            for tray in unit.get("tray", [])
        )
        vt_sig = (
            (
                vt_tray.get("tag_uid"),
                vt_tray.get("remain"),
                vt_tray.get("tray_info_idx"),
                vt_tray.get("tray_type"),
            )
            if isinstance(vt_tray, dict)
            else None
        )
        return (trays, vt_sig, tray_now)

    def _handle_print_update(self, print_data: dict) -> None:
        """Merge incoming print data into current status."""
        command = print_data.get("command")
        logger.debug(f"Print update: command={command}")

        ams_changed = (
            "ams" in print_data or "vt_tray" in print_data or "tray_now" in print_data
        )
        with self._status_lock:
            old_state = self._current_status.get("gcode_state")
            updated = {**self._current_status, **print_data}
            self._current_status = updated
            new_state = updated.get("gcode_state")
            if old_state != new_state:
                self._run_epoch += 1
            run_epoch = self._run_epoch
            ams = updated.get("ams")
            vt_tray = updated.get("vt_tray")
            tray_now = updated.get("tray_now")
            task_id = self._task_id_from_status(updated)
            should_check_ams = bool(
                ams and (ams_changed or self._ams_dirty or self._ams_signature is None)
            )

        if should_check_ams:
            signature = self._ams_signature_for(ams, vt_tray=vt_tray, tray_now=tray_now)
            start_sync = False
            now = time.time()
            with self._status_lock:
                if signature == self._ams_signature:
                    self._ams_dirty = False
                elif now >= self._ams_retry_after and now - self._last_ams_sync > 2:
                    self._ams_signature = signature
                    self._last_ams_sync = now
                    self._ams_dirty = False
                    start_sync = True
                else:
                    self._ams_dirty = True
            if start_sync:
                threading.Thread(
                    target=self._sync_ams_trays,
                    args=(ams, signature, vt_tray, tray_now),
                    daemon=True,
                ).start()

        if self._reconcile_on_ams and ams:
            self._reconcile_on_ams = False
            threading.Thread(target=self._reconcile_open_jobs, daemon=True).start()

        if (
            old_state in (None, "IDLE", "FINISH", "FAILED", "PREPARE", "PAUSE")
            and new_state == "RUNNING"
        ):
            self._clear_finish_request(task_id, run_epoch)
            logger.info("Print started")
            self._on_print_started(task_id)

        # After a restart the first report is already RUNNING or FINISH, so
        # waiting for a witnessed RUNNING -> FINISH edge loses the print.
        # The finish handler is idempotent, so a repeated edge is harmless.
        if old_state in (None, "RUNNING", "PAUSE") and new_state in (
            "FINISH",
            "FAILED",
        ):
            logger.info(f"Print finished with state: {new_state}")
            self._on_print_finished(new_state, task_id)

    def current_task_id(self) -> str | None:
        """Return the task id the printer is executing right now."""
        return self._current_task_id()

    def _current_task_id(self) -> str | None:
        """Return the cloud task id reported by the printer, if any."""
        with self._status_lock:
            return self._task_id_from_status(self._current_status)

    def _on_print_finished(self, state: str, task_id: str | None = None) -> None:
        """Called when a print completes or fails."""
        t = threading.Thread(
            target=self._save_print_job, args=(task_id, state), daemon=True
        )
        t.start()

    def _remember_started_task(self, task_id: str | None) -> None:
        if not task_id:
            return
        key = str(task_id)
        with self._started_lock:
            self._started_tasks[key] = time.monotonic()
            self._started_tasks.move_to_end(key)
            while len(self._started_tasks) > 64:
                self._started_tasks.popitem(last=False)

    def _was_started(self, task_id: str | None) -> bool:
        if not task_id:
            return False
        with self._started_lock:
            return str(task_id) in self._started_tasks

    def forget_started_task(self, task_id: str | None) -> None:
        """Stop treating a task as a genuine print after the user deletes it."""
        if not task_id:
            return
        with self._started_lock:
            self._started_tasks.pop(str(task_id), None)

    def _clear_finish_request(
        self, task_id: str | None, run_epoch: int | None = None
    ) -> None:
        """A RUNNING edge starts a fresh finish budget for a retried task."""
        if not task_id or not self.serial:
            return
        if run_epoch is not None and not self._is_run_still_active(task_id, run_epoch):
            return
        try:
            with Session(engine) as session:
                job = session.exec(
                    select(PrintJob)
                    .where(PrintJob.device_id == self.serial)
                    .where(PrintJob.bambu_task_id == str(task_id))
                    .with_for_update()
                ).first()
                if not job:
                    return
                if run_epoch is not None and not self._is_run_still_active(
                    task_id, run_epoch
                ):
                    return
                job.status = 4
                job.finished_at = None
                job.finish_requested_at = None
                job.finish_attempts = 0
                job.finish_state = None
                job.notified_at = None
                # Keep deduction_spools: the deferred map and the open state
                # are not mutually exclusive, and the eventual finish still
                # needs the rolls recorded for the previous run.
                session.add(job)
                session.commit()
        except Exception as exc:
            logger.error("Could not clear the finish budget for %s: %s", task_id, exc)

    def _ensure_open_placeholder(self, task_id: str) -> None:
        """Create an open row for a start whose insert was lost."""
        if not self.serial:
            return
        try:
            with Session(engine) as session:
                existing = session.exec(
                    select(PrintJob)
                    .where(PrintJob.device_id == self.serial)
                    .where(PrintJob.bambu_task_id == str(task_id))
                ).first()
                if existing:
                    return
                session.execute(
                    pg_insert(PrintJob)
                    .values(
                        id=uuid.uuid4(),
                        title="Unknown",
                        status=4,
                        bambu_task_id=str(task_id),
                        device_id=self.serial,
                    )
                    .on_conflict_do_nothing(
                        index_elements=["device_id", "bambu_task_id"]
                    )
                )
                session.commit()
                logger.info("Created a placeholder for observed start %s", task_id)
        except Exception as exc:
            logger.error("Could not create a placeholder for task %s: %s", task_id, exc)

    def _defer_finish(self, task_id: str | None, state: str | None) -> None:
        """Persist a finish request that cannot be processed yet."""
        if not task_id or not self.serial:
            return
        try:
            with Session(engine) as session:
                job = session.exec(
                    select(PrintJob)
                    .where(PrintJob.device_id == self.serial)
                    .where(PrintJob.bambu_task_id == str(task_id))
                ).first()
                if not job or job.status != 4:
                    return
                now = datetime.now(UTC)
                if job.finish_requested_at is None:
                    job.finish_requested_at = now
                job.finish_attempts = (job.finish_attempts or 0) + 1
                if state:
                    job.finish_state = state
                if job.finish_attempts >= MAX_FINISH_ATTEMPTS:
                    job.status = 2 if (job.finish_state or "FINISH") == "FINISH" else 3
                    job.finished_at = job.finished_at or now
                    logger.warning(
                        "Giving up on task %s after %s finish attempts; "
                        "closing as status %s without a deduction",
                        task_id,
                        job.finish_attempts,
                        job.status,
                    )
                session.add(job)
                session.commit()
        except Exception as exc:
            logger.error("Could not record the finish retry for %s: %s", task_id, exc)

    def _on_print_started(self, task_id: str | None = None) -> None:
        self._remember_started_task(task_id)
        with self._status_lock:
            run_epoch = self._run_epoch
        t = threading.Thread(
            target=self._save_print_job_init,
            args=(task_id, run_epoch),
            daemon=True,
        )
        t.start()

    def _printer_is_live(self) -> bool:
        return (
            self._connected
            and self._last_seen is not None
            and time.monotonic() - self._last_seen < WATCHDOG_TIMER * 2
        )

    def _close_stale_job(self, task_id: str) -> None:
        """Close a status-4 job whose cloud task has been missing for too long."""
        if not self.serial:
            return
        try:
            with Session(engine) as session:
                job = session.exec(
                    select(PrintJob)
                    .where(PrintJob.device_id == self.serial)
                    .where(PrintJob.bambu_task_id == task_id)
                ).first()
                if not job or job.status != 4:
                    return
                now = datetime.now(UTC)
                with self._status_lock:
                    state = self._current_status.get("gcode_state")
                    current_task = self._task_id_from_status(self._current_status)
                live = self._printer_is_live()
                silence = (
                    time.monotonic() - self._last_seen
                    if self._last_seen is not None
                    else None
                )
                if state == "RUNNING" and current_task == task_id:
                    if silence is None or silence < STALE_OPEN_JOB_HOURS * 3600:
                        logger.info(
                            "Not closing task %s while it is the current print "
                            "and the printer was heard from recently",
                            task_id,
                        )
                        return
                if state not in ("IDLE", "FINISH", "FAILED") and live:
                    logger.info(
                        "Not closing task %s while the printer reports %s",
                        task_id,
                        state or "no state",
                    )
                    return
                if not live:
                    count = self._stale_job_counts.get(task_id, 0) + 1
                    self._stale_job_counts[task_id] = count
                    if count < 2:
                        logger.info(
                            "Waiting for a second non-live pass before closing task %s",
                            task_id,
                        )
                        return
                else:
                    self._stale_job_counts.pop(task_id, None)
                failed = state == "FAILED"
                job.status = 3 if failed else 2
                job.finished_at = now
                job.finish_requested_at = job.finish_requested_at or now
                job.finish_state = job.finish_state or (
                    "FAILED" if failed else "FINISH"
                )
                session.add(job)
                session.commit()
                self._stale_job_counts.pop(task_id, None)
                logger.warning(
                    "Closed stale open job %s after %s hours without a task",
                    task_id,
                    STALE_OPEN_JOB_HOURS,
                )
        except Exception as exc:
            logger.error("Could not close stale job %s: %s", task_id, exc)

    def _deduct_persisted_job(self, task_id: str, task: dict | None) -> None:
        """Deduct a closed job from its stored mapping when the cloud lags."""
        try:
            with Session(engine) as session:
                job = session.exec(
                    select(PrintJob)
                    .where(PrintJob.device_id == self.serial)
                    .where(PrintJob.bambu_task_id == task_id)
                    .with_for_update()
                ).first()
                if not job or job.status == 4 or job.filament_deducted_at is not None:
                    return
                if job.finish_state == "ABANDONED":
                    return
                if job.finish_state == "LEGACY" and not self._has_reliable_identity(
                    job
                ):
                    # No roll identity was recorded for this finish. The
                    # trays loaded now may be different rolls, so never
                    # resolve the historical slots against them.
                    return

                persisted: list[dict] = []
                if job.ams_detail_mapping:
                    try:
                        parsed = json.loads(job.ams_detail_mapping)
                        if isinstance(parsed, list):
                            persisted = parsed
                    except json.JSONDecodeError:
                        persisted = []
                task_mapping = (task or {}).get("amsDetailMapping") or []
                mapping = task_mapping if task_mapping else persisted
                weight = (task or {}).get("weight") or job.weight

                total = 0.0
                if mapping:
                    for slot in mapping:
                        try:
                            total += float(slot.get("weight") or 0)
                        except (TypeError, ValueError):
                            continue
                    if total <= 0:
                        return
                elif not weight:
                    return

                if mapping and (task or {}).get("status") == 4:
                    # A still-running task may report partial per-slot
                    # weights. Only deduct when the reported total matches the
                    # job weight; otherwise wait for the final payload.
                    try:
                        job_weight = float(weight or 0)
                    except (TypeError, ValueError):
                        job_weight = 0.0
                    if job_weight <= 0 or total + 0.5 < job_weight:
                        logger.info(
                            "Task %s is still running with a partial mapping; "
                            "leaving the deduction for a later pass",
                            task_id,
                        )
                        return

                resolved = self._load_deduction_spools(session, job)
                recorded = self._recorded_slot_keys(job)
                deleted = recorded - set(resolved)
                if deleted:
                    # The rolls recorded for these slots are gone. Never
                    # charge the tray's current occupant; charge the
                    # surviving recorded slots and accept the gap.
                    logger.warning(
                        "Some rolls recorded for task %s are gone; charging "
                        "the surviving rolls",
                        task_id,
                    )
                if mapping:
                    weighted = self._weighted_slot_keys(mapping)
                    if not resolved and len(mapping) == 1 and job.spool_id:
                        key = self._mapping_slot_key(mapping[0]) or (-1, 0)
                        spool = session.get(Spool, job.spool_id)
                        if key and spool:
                            resolved[key] = spool
                    missing = weighted - set(resolved) - deleted
                    if missing:
                        logger.warning(
                            "AMS slot(s) for task %s were never recorded; "
                            "recording gaps instead of charging a later tray",
                            task_id,
                        )
                    if any(
                        resolved[key].remaining_unknown
                        for key in weighted
                        if key in resolved
                    ):
                        logger.warning(
                            "AMS slot(s) for task %s have unknown weight; "
                            "leaving the delayed deduction unclaimed",
                            task_id,
                        )
                        return
                    if not self._has_chargeable_slot(
                        session, job, mapping, resolved, weight
                    ):
                        logger.warning(
                            "Task %s has no chargeable recorded roll; leaving "
                            "the deduction unclaimed",
                            task_id,
                        )
                        return
                    if (task or {}).get("status") == 4 and missing:
                        logger.warning(
                            "Task %s is still running with unrecorded slot(s); "
                            "leaving them unclaimed for a later pass",
                            task_id,
                        )
                        return
                    result = self._claim_and_deduct_mapped_slots(
                        session, job, mapping, resolved
                    )
                    if result is None:
                        logger.warning(
                            "AMS slot(s) for task %s have unknown weight; "
                            "leaving the delayed deduction unclaimed",
                            task_id,
                        )
                        return
                    slots_ok, charged_keys = result
                    if not slots_ok:
                        logger.warning(
                            "Task %s has no chargeable slot; leaving the "
                            "deduction unclaimed",
                            task_id,
                        )
                        return
                    charged_resolved = {
                        key: resolved[key] for key in charged_keys if key in resolved
                    }
                    usage = self._build_filament_usage(
                        session,
                        {"amsDetailMapping": mapping, "weight": weight},
                        charged_resolved,
                        job.filament_id,
                        weight,
                    )
                    if usage:
                        primary = max(usage, key=lambda key: usage[key]["weight"] or 0)
                        job.filament_id = uuid.UUID(primary)
                        total_cost = sum(item["cost"] or 0 for item in usage.values())
                        if total_cost:
                            job.estimated_cost = round(total_cost, 2)
                    if self._claim_filament_deduction(session, job.id):
                        if usage:
                            self._persist_filament_usage(session, job, usage)
                        job.finish_state = None
                        session.commit()
                        logger.info(
                            "Deducted the persisted payload for task %s", task_id
                        )
                    else:
                        logger.info(
                            "Skipped deduction for task %s: already claimed",
                            task_id,
                        )
                        session.rollback()
                    return

                # No mapping: use the spool recorded at start, never the
                # spool that happens to be loaded during the retry.
                if not job.spool_id:
                    return
                spool = session.exec(
                    select(Spool)
                    .where(Spool.id == job.spool_id)
                    .with_for_update()
                    .execution_options(populate_existing=True)
                ).first()
                if not spool or spool.remaining_unknown:
                    return
                if self._claim_filament_deduction(session, job.id):
                    self._subtract_spool_weight(session, spool, weight)
                    filament_id = spool.filament_id or job.filament_id
                    if filament_id is not None:
                        self._persist_fallback_usage(
                            session,
                            job,
                            filament_id,
                            weight,
                            self._filament_usage_cost(session, filament_id, weight),
                        )
                    job.finish_state = None
                    session.commit()
                    logger.info("Deducted the persisted payload for task %s", task_id)
        except Exception as exc:
            logger.error("Could not deduct the persisted job %s: %s", task_id, exc)

    def _reconcile_open_jobs(self) -> None:
        """Retry open jobs and finished jobs whose deduction was deferred."""
        if not self.serial:
            return
        if not self._reconcile_lock.acquire(blocking=False):
            return
        try:
            cutoff = datetime.now(UTC) - timedelta(hours=DEDUCTION_RETRY_HOURS)
            with Session(engine) as session:
                open_rows = session.exec(
                    select(
                        PrintJob.bambu_task_id,
                        PrintJob.finish_requested_at,
                        PrintJob.start_time,
                        PrintJob.created_at,
                    )
                    .where(PrintJob.device_id == self.serial)
                    .where(PrintJob.status == 4)
                    .where(col(PrintJob.bambu_task_id).is_not(None))
                ).all()
                open_ids = [row[0] for row in open_rows]
                requested_ids = {row[0] for row in open_rows if row[1] is not None}
                open_started = {
                    row[0]: (row[2] or row[3]) for row in open_rows if row[0]
                }
                pending_ids = session.exec(
                    select(PrintJob.bambu_task_id)
                    .where(PrintJob.device_id == self.serial)
                    .where(PrintJob.status != 4)
                    .where(col(PrintJob.status).is_not(None))
                    .where(col(PrintJob.filament_deducted_at).is_(None))
                    .where(col(PrintJob.bambu_task_id).is_not(None))
                    .where(col(PrintJob.finished_at).is_not(None))
                    .where(col(PrintJob.finished_at) >= cutoff)
                    .where(func.coalesce(PrintJob.finish_state, "") != "LEGACY")
                ).all()
                abandoned_rows = session.exec(
                    select(PrintJob.id, PrintJob.bambu_task_id)
                    .where(PrintJob.device_id == self.serial)
                    .where(PrintJob.status != 4)
                    .where(col(PrintJob.status).is_not(None))
                    .where(col(PrintJob.filament_deducted_at).is_(None))
                    .where(col(PrintJob.bambu_task_id).is_not(None))
                    .where(col(PrintJob.finished_at).is_not(None))
                    .where(col(PrintJob.finished_at) < cutoff)
                    .where(func.coalesce(PrintJob.finish_state, "") != "LEGACY")
                    .where(
                        or_(
                            col(PrintJob.finish_state).is_(None),
                            PrintJob.finish_state != "ABANDONED",
                        )
                    )
                ).all()
                for job_id, task_id in abandoned_rows:
                    result = session.execute(
                        update(PrintJob)
                        .where(PrintJob.id == job_id)
                        .where(PrintJob.status != 4)
                        .where(col(PrintJob.status).is_not(None))
                        .where(col(PrintJob.filament_deducted_at).is_(None))
                        .where(col(PrintJob.finished_at).is_not(None))
                        .where(PrintJob.finished_at < cutoff)
                        .where(func.coalesce(PrintJob.finish_state, "") != "LEGACY")
                        .where(
                            or_(
                                col(PrintJob.finish_state).is_(None),
                                PrintJob.finish_state != "ABANDONED",
                            )
                        )
                        .values(finish_state="ABANDONED")
                    )
                    if result.rowcount:
                        logger.warning(
                            "Abandoning filament deduction for task %s after "
                            "%s hours without a resolution",
                            task_id,
                            DEDUCTION_RETRY_HOURS,
                        )
                if abandoned_rows:
                    session.commit()

            pending_set = set(pending_ids)
            task_ids = [
                tid
                for tid in dict.fromkeys([*open_ids, *pending_ids])
                if tid is not None
            ]
            if not task_ids:
                return
            tasks_by_id = self._fetch_reconcile_tasks_batch()
            for task_id in task_ids:
                try:
                    task = (
                        tasks_by_id.get(str(task_id))
                        if tasks_by_id is not None
                        else self._fetch_cloud_task(str(task_id))
                    )
                    if not task or task.get("status") == 4:
                        if task_id in pending_set:
                            # The job is already closed locally. Deduct from
                            # the stored mapping even if the cloud stays at 4.
                            self._deduct_persisted_job(str(task_id), task)
                        elif task is not None and task.get("status") == 4:
                            started = open_started.get(task_id)
                            if started and started < datetime.now(UTC) - timedelta(
                                hours=STALE_OPEN_JOB_HOURS
                            ):
                                self._close_stale_job(str(task_id))
                        elif task is None and task_id in requested_ids:
                            # Only a finish that was already observed may
                            # start the bounded close countdown; a running
                            # print with a lagging task list must stay open.
                            with self._status_lock:
                                last_state = self._current_status.get("gcode_state")
                            self._defer_finish(
                                str(task_id),
                                last_state
                                if last_state in ("FINISH", "FAILED")
                                else None,
                            )
                        elif task is None:
                            started = open_started.get(task_id)
                            if started and started < datetime.now(UTC) - timedelta(
                                hours=STALE_OPEN_JOB_HOURS
                            ):
                                self._close_stale_job(str(task_id))
                        continue
                    state = "FINISH" if task.get("status") == 2 else "FAILED"
                    self._save_print_job(str(task_id), state, task)
                except Exception as exc:
                    # One unreadable task must not block the remaining jobs.
                    logger.error("Could not reconcile print task %s: %s", task_id, exc)
        except Exception as exc:
            logger.error("Print job reconciliation failed: %s", exc)
        finally:
            self._reconcile_lock.release()

    def _active_spool(self, session: Session) -> Spool | None:
        """Return the spool loaded in this printer, not another printer.

        ``printer_id`` alone is not enough: a stale ``active = false`` row can
        keep the id after an interrupted move. The oldest current spool wins.
        """
        if not self.serial:
            return None
        printer = session.exec(
            select(Printer).where(Printer.serial == self.serial)
        ).first()
        if not printer:
            return None
        return session.exec(
            select(Spool)
            .where(Spool.printer_id == printer.id)
            .where(col(Spool.active).is_(True))
            .order_by(col(Spool.created_at).asc(), col(Spool.id).asc())
        ).first()

    @staticmethod
    def _real_tag(tag: str | None) -> str | None:
        value = (tag or "").strip()
        if not value or set(value) <= {"0"}:
            return None
        return value

    @staticmethod
    def _tray_color(tray: dict) -> str | None:
        raw = str(tray.get("tray_color") or "").strip().lstrip("#")
        if len(raw) < 6:
            return None
        return f"#{raw[:6].lower()}"

    @staticmethod
    def _reported_tray_weight(tray: dict) -> float | None:
        try:
            value = float(tray.get("tray_weight") or 0)
        except (TypeError, ValueError):
            return None
        return value if value > 0 else None

    @staticmethod
    def _tray_weight(tray: dict) -> float:
        return BambuClient._reported_tray_weight(tray) or 1000.0

    @staticmethod
    def _tray_remain_percent(tray: dict) -> float | None:
        """Return the AMS percentage, or None when it has no measurement."""
        raw = tray.get("remain")
        if raw is None:
            return None
        try:
            value = float(raw)
        except (TypeError, ValueError):
            return None
        if value < 0:
            return None
        return max(0.0, min(100.0, value))

    @staticmethod
    def _tray_remaining(tray: dict, total: float) -> float | None:
        pct = BambuClient._tray_remain_percent(tray)
        if pct is None:
            return None
        return round(max(0.0, min(total, total * pct / 100)), 1)

    def _ams_filament(self, session: Session, tray: dict) -> Filament:
        info_idx = tray.get("tray_info_idx") or tray.get("setting_id") or None
        color = self._tray_color(tray)
        material = str(tray.get("tray_type") or "Unknown")
        series = str(tray.get("tray_sub_brands") or "")
        label = str(tray.get("tray_id_name") or "")
        brand = (
            "Bambu Lab"
            if info_idx
            and str(info_idx).startswith("GF")
            and not str(info_idx).endswith(("98", "99"))
            else "Unknown"
        )

        weight = self._reported_tray_weight(tray)
        filament = None
        if info_idx:
            query = select(Filament).where(
                Filament.bambu_info_idx == info_idx,
                func.lower(Filament.color_hex) == (color or "").lower(),
            )
            if series:
                # ABS and ABS-GF can share a preset id and colour; the
                # reported series is what tells them apart.
                query = query.where(func.lower(Filament.series) == series.lower())
            if weight is not None:
                query = query.order_by(
                    (Filament.spool_weight_g == weight).desc(),
                    col(Filament.created_at).asc(),
                )
            else:
                query = query.order_by(col(Filament.created_at).asc())
            filament = session.exec(query).first()
        if not filament and color:
            # The AMS sometimes reports a different preset id than the box
            # catalog. Fall back to brand + material + colour (+ series when
            # the tray names one) so a tray does not attach to another brand's
            # filament or collapse the white Support SKUs.
            base = select(Filament).where(
                func.lower(Filament.color_hex) == color.lower(),
                func.lower(Filament.material) == material.lower(),
                func.lower(Filament.brand) == brand.lower(),
            )
            if series:
                # The series identifies the product. A package weight that
                # differs from the stored default is still the same product,
                # so prefer a same-weight row without excluding the others.
                query = base.where(func.lower(Filament.series) == series.lower())
                if weight is not None:
                    query = query.order_by(
                        (Filament.spool_weight_g == weight).desc(),
                        col(Filament.created_at).asc(),
                    )
                else:
                    query = query.order_by(col(Filament.created_at).asc())
                filament = session.exec(query).first()
                if not filament:
                    # Adopt a pre-series row and backfill it rather than
                    # splitting the same product into a duplicate. Do not
                    # guess when the colour group names several products.
                    known_series = catalog_series_for(brand, material, color)
                    if len(known_series) <= 1:
                        query = base.where(col(Filament.series).is_(None))
                        if weight is not None:
                            query = query.order_by(
                                (Filament.spool_weight_g == weight).desc(),
                                col(Filament.created_at).asc(),
                            )
                        else:
                            query = query.order_by(col(Filament.created_at).asc())
                        filament = session.exec(query).first()
                        if filament:
                            filament.series = series
                            session.add(filament)
            else:
                # A tray with no series cannot identify which product a
                # legacy row belongs to in an ambiguous colour group.
                known_series = catalog_series_for(brand, material, color)
                if len(known_series) <= 1:
                    query = base.where(col(Filament.series).is_(None))
                    if weight is not None:
                        query = query.order_by(
                            (Filament.spool_weight_g == weight).desc(),
                            col(Filament.created_at).asc(),
                        )
                    else:
                        query = query.order_by(col(Filament.created_at).asc())
                    filament = session.exec(query).first()
        if filament:
            return filament

        def temp(key: str) -> int | None:
            try:
                value = int(float(tray.get(key) or 0))
            except (TypeError, ValueError):
                return None
            return value or None

        filament = Filament(
            brand=brand,
            material=material,
            series=series or None,
            color_name=(
                label
                or BAMBU_COLOR_NAMES.get(color or "")
                or f"{series or material} {color or ''}".strip()
            ),
            color_hex=color or "#9ca3af",
            nozzle_temp_min=temp("nozzle_temp_min"),
            nozzle_temp_max=temp("nozzle_temp_max"),
            bed_temp=temp("bed_temp"),
            bambu_info_idx=str(info_idx) if info_idx else None,
            spool_weight_g=self._tray_weight(tray),
            notes="Auto-created from AMS",
        )
        session.add(filament)
        session.flush()
        return filament

    def _match_untagged_spool(
        self,
        session: Session,
        filament_id: uuid.UUID,
        remain_pct: float | None,
        printer_id: uuid.UUID,
        *,
        ams_id: int | None = None,
        tray_id: int | None = None,
    ) -> Spool | None:
        """Return an untagged spool whose weight matches the AMS estimate.

        FIFO decides between equally plausible spools. A tray whose estimate is
        unknown never adopts anything, and a partial tray never adopts a full
        spool, because the weight difference is too large. Untagged spools
        explicitly seated in a different AMS slot on this printer are excluded
        so inserting a tagged roll in another slot cannot steal them.
        """
        if remain_pct is None:
            return None
        other_ams_trays = select(PrinterTraySpool.spool_id).where(
            PrinterTraySpool.printer_id == printer_id,
            PrinterTraySpool.ams_id >= 0,
        )
        if ams_id is not None and tray_id is not None:
            other_ams_trays = other_ams_trays.where(
                or_(
                    PrinterTraySpool.ams_id != ams_id,
                    PrinterTraySpool.tray_id != tray_id,
                )
            )
        candidates = session.exec(
            select(Spool)
            .where(
                Spool.filament_id == filament_id,
                col(Spool.tag_uid).is_(None),
                # A spool already assigned to this printer is still a valid
                # candidate unless explicitly seated in another AMS tray.
                or_(
                    col(Spool.printer_id).is_(None),
                    Spool.printer_id == printer_id,
                ),
                col(Spool.id).not_in(other_ams_trays),
                col(Spool.remaining_unknown).is_(False),
            )
            .order_by(col(Spool.created_at).asc(), col(Spool.id).asc())
        ).all()
        best: Spool | None = None
        best_delta: float | None = None
        for candidate in candidates:
            if candidate.total_weight_g <= 0:
                continue
            candidate_pct = candidate.remaining_g / candidate.total_weight_g * 100
            delta = abs(candidate_pct - remain_pct)
            if delta <= 15.0 and (best_delta is None or delta < best_delta):
                best = candidate
                best_delta = delta
        return best

    def _sync_ams_trays(
        self,
        ams: dict,
        signature: _AmsSignature | str,
        vt_tray: Any = _UNSET,
        tray_now: Any = _UNSET,
    ) -> bool:
        if not self.serial:
            return False
        if vt_tray is _UNSET or tray_now is _UNSET:
            with self._status_lock:
                if vt_tray is _UNSET:
                    vt_tray = self._current_status.get("vt_tray")
                if tray_now is _UNSET:
                    tray_now = self._current_status.get("tray_now")
        with self._ams_lock:
            ok = self._sync_ams_trays_inner(ams, vt_tray=vt_tray, tray_now=tray_now)
        with self._status_lock:
            if ok:
                self._ams_failures = 0
                self._ams_retry_after = 0.0
            elif self._ams_signature == signature:
                # Let the next identical report retry, but back off so a
                # permanent failure does not hit the database every two seconds.
                self._ams_failures += 1
                delay = min(300.0, 30.0 * (2 ** (self._ams_failures - 1)))
                self._ams_retry_after = time.time() + delay
                self._ams_signature = None
        return ok

    @staticmethod
    def _tray_is_explicitly_empty(tray: dict, tag: str | None) -> bool:
        """True when the AMS reports an empty tray, not a partial payload.

        Synthetic test payloads omit ``tray_type``/``tray_info_idx``; only an
        explicit empty report (keys present with empty values) unloads a
        manually assigned untagged spool.
        """
        if tag:
            return False
        if "tray_type" not in tray and "tray_info_idx" not in tray:
            return False
        return not (tray.get("tray_type") or tray.get("tray_info_idx"))

    def _clear_tray_slot(
        self,
        session: Session,
        printer_id: uuid.UUID,
        ams_id: int,
        tray_id: int,
        *,
        row: PrinterTraySpool | None | object = _UNSET,
        displaced: Spool | None | object = _UNSET,
    ) -> PrinterTraySpool | None:
        """Remove the spool seated in one slot and clear its printer state."""
        target = (
            session.exec(
                select(PrinterTraySpool).where(
                    PrinterTraySpool.printer_id == printer_id,
                    PrinterTraySpool.ams_id == ams_id,
                    PrinterTraySpool.tray_id == tray_id,
                )
            ).first()
            if row is _UNSET
            else row
        )
        if not isinstance(target, PrinterTraySpool):
            return None
        spool = (
            session.get(Spool, target.spool_id) if displaced is _UNSET else displaced
        )
        session.delete(target)
        if isinstance(spool, Spool):
            if spool.printer_id == printer_id:
                spool.printer_id = None
            spool.active = False
            session.add(spool)
        return target

    def _seat_spool_in_tray(
        self,
        session: Session,
        *,
        printer_id: uuid.UUID,
        ams_id: int,
        tray_id: int,
        spool: Spool,
        existing_row: PrinterTraySpool | None | object = _UNSET,
    ) -> tuple[PrinterTraySpool, bool]:
        """Upsert the tray row for a spool, keeping one row per physical roll.

        Returns ``(row, moved)`` where ``moved`` is true when an existing row
        changed coordinates and must be flushed before another insert can reuse
        its old slot.
        """
        now = datetime.now(UTC)
        row = (
            session.exec(
                select(PrinterTraySpool).where(PrinterTraySpool.spool_id == spool.id)
            ).first()
            if existing_row is _UNSET
            else existing_row
        )
        if not isinstance(row, PrinterTraySpool):
            created = PrinterTraySpool(
                printer_id=printer_id,
                ams_id=ams_id,
                tray_id=tray_id,
                spool_id=spool.id,
                loaded_at=now,
                updated_at=now,
            )
            session.add(created)
            return created, False
        if (
            row.printer_id == printer_id
            and row.ams_id == ams_id
            and row.tray_id == tray_id
        ):
            row.updated_at = now
            session.add(row)
            return row, False
        row.printer_id = printer_id
        row.ams_id = ams_id
        row.tray_id = tray_id
        row.loaded_at = now
        row.updated_at = now
        session.add(row)
        return row, True

    def _sync_ams_trays_inner(
        self,
        ams: dict,
        *,
        vt_tray: Any = _UNSET,
        tray_now: Any = _UNSET,
    ) -> bool:
        """Create and update spools from AMS trays reported by the printer."""
        try:
            if vt_tray is _UNSET or tray_now is _UNSET:
                with self._status_lock:
                    if vt_tray is _UNSET:
                        vt_tray = self._current_status.get("vt_tray")
                    if tray_now is _UNSET:
                        tray_now = self._current_status.get("tray_now")
            with Session(engine) as session:
                printer = session.exec(
                    select(Printer).where(Printer.serial == self.serial)
                ).first()
                if not printer:
                    return True

                try:
                    resolved_tray_now: int | None = int(tray_now)
                except (TypeError, ValueError):
                    resolved_tray_now = None

                active_spool: Spool | None = None
                trays: list[tuple[dict, bool, int, int]] = []
                for unit in ams.get("ams", []):
                    try:
                        ams_id = int(unit.get("id") or 0)
                    except (TypeError, ValueError):
                        ams_id = 0
                    for tray in unit.get("tray", []):
                        try:
                            tray_id = int(tray.get("id") or 0)
                        except (TypeError, ValueError):
                            tray_id = 0
                        trays.append(
                            (
                                tray,
                                resolved_tray_now == (ams_id * 4 + tray_id),
                                ams_id,
                                tray_id,
                            )
                        )

                external = vt_tray
                if external:
                    trays.append((external, resolved_tray_now == 254, -1, 0))

                reported_tags = {
                    tag
                    for tray, _, _, _ in trays
                    if (tag := self._real_tag(tray.get("tag_uid")))
                }
                spools_by_tag: dict[str, Spool] = {}
                spools_by_id: dict[uuid.UUID, Spool] = {}
                if reported_tags:
                    for sp in session.exec(
                        select(Spool).where(col(Spool.tag_uid).in_(reported_tags))
                    ).all():
                        if sp.tag_uid is not None:
                            spools_by_tag[sp.tag_uid] = sp
                        spools_by_id[sp.id] = sp
                prefetched_spool_ids = set(spools_by_id)

                tray_stmt = select(PrinterTraySpool)
                if prefetched_spool_ids:
                    tray_stmt = tray_stmt.where(
                        or_(
                            PrinterTraySpool.printer_id == printer.id,
                            col(PrinterTraySpool.spool_id).in_(prefetched_spool_ids),
                        )
                    )
                else:
                    tray_stmt = tray_stmt.where(
                        PrinterTraySpool.printer_id == printer.id
                    )
                tray_rows_by_slot: dict[tuple[int, int], PrinterTraySpool] = {}
                tray_rows_by_spool: dict[uuid.UUID, PrinterTraySpool] = {}
                for row in session.exec(tray_stmt).all():
                    tray_rows_by_spool[row.spool_id] = row
                    if row.printer_id == printer.id:
                        tray_rows_by_slot[(row.ams_id, row.tray_id)] = row

                for tray, is_active, ams_id, tray_id in trays:
                    slot_key = (ams_id, tray_id)
                    tag = self._real_tag(tray.get("tag_uid"))
                    if not tag:
                        if self._tray_is_explicitly_empty(tray, tag):
                            existing_row = tray_rows_by_slot.get(slot_key)
                            if existing_row is not None:
                                displaced: Spool | None | object = spools_by_id.get(
                                    existing_row.spool_id, _UNSET
                                )
                                if self._clear_tray_slot(
                                    session,
                                    printer.id,
                                    ams_id,
                                    tray_id,
                                    row=existing_row,
                                    displaced=displaced,
                                ):
                                    tray_rows_by_slot.pop(slot_key, None)
                                    tray_rows_by_spool.pop(existing_row.spool_id, None)
                                    session.flush()
                        elif tray.get("tray_type") or tray.get("tray_info_idx"):
                            # An untagged roll now occupies this slot; evict
                            # any stale tagged occupant so it cannot be
                            # charged for prints using the new roll.
                            stale_row = tray_rows_by_slot.get(slot_key)
                            if stale_row is not None:
                                occupant = spools_by_id.get(stale_row.spool_id)
                                if occupant is None:
                                    occupant = session.get(Spool, stale_row.spool_id)
                                    if occupant is not None:
                                        spools_by_id[occupant.id] = occupant
                                if occupant and self._real_tag(occupant.tag_uid):
                                    if self._clear_tray_slot(
                                        session,
                                        printer.id,
                                        ams_id,
                                        tray_id,
                                        row=stale_row,
                                        displaced=occupant,
                                    ):
                                        tray_rows_by_slot.pop(slot_key, None)
                                        tray_rows_by_spool.pop(stale_row.spool_id, None)
                                        session.flush()
                        continue
                    total = self._tray_weight(tray)
                    remain_pct = self._tray_remain_percent(tray)
                    remaining = self._tray_remaining(tray, total)
                    spool = spools_by_tag.get(tag)
                    newly_created = False
                    if not spool:
                        filament = self._ams_filament(session, tray)
                        # The barcode is SKU-level, so identical spools cannot
                        # be told apart until the AMS reads their RFID tags.
                        # Adopt an untagged spool only when its recorded weight
                        # is close to the AMS estimate; a partial tray must
                        # never consume a full library spool.
                        spool = self._match_untagged_spool(
                            session,
                            filament.id,
                            remain_pct,
                            printer.id,
                            ams_id=ams_id,
                            tray_id=tray_id,
                        )
                        if spool:
                            spool.tag_uid = tag
                            scaled = self._tray_remaining(tray, spool.total_weight_g)
                            if scaled is not None:
                                spool.remaining_g = scaled
                                spool.remaining_unknown = False
                            session.add(spool)
                        else:
                            newly_created = True
                            spool = Spool(
                                filament_id=filament.id,
                                total_weight_g=total,
                                # Keep the nominal capacity as a placeholder;
                                # the flag keeps it out of stock math and the
                                # UI shows "unknown" instead.
                                remaining_g=(
                                    remaining if remaining is not None else total
                                ),
                                remaining_unknown=remaining is None,
                                tag_uid=tag,
                                source="ams",
                                price_per_kg=filament.default_price_per_kg,
                            )
                            session.add(spool)
                        session.flush()
                        spools_by_tag[tag] = spool
                        spools_by_id[spool.id] = spool
                    else:
                        if remaining is not None:
                            scaled = self._tray_remaining(tray, spool.total_weight_g)
                            if scaled is not None:
                                spool.remaining_g = scaled
                                spool.remaining_unknown = False
                        if is_active:
                            spool.last_used_at = datetime.now(UTC)

                    # A different tagged spool replaced whatever was seated in
                    # this exact slot; evict only that slot's occupant.
                    existing_slot = tray_rows_by_slot.get(slot_key)
                    if existing_slot is not None and existing_slot.spool_id != spool.id:
                        displaced_occ: Spool | None | object = spools_by_id.get(
                            existing_slot.spool_id, _UNSET
                        )
                        if self._clear_tray_slot(
                            session,
                            printer.id,
                            ams_id,
                            tray_id,
                            row=existing_slot,
                            displaced=displaced_occ,
                        ):
                            tray_rows_by_slot.pop(slot_key, None)
                            tray_rows_by_spool.pop(existing_slot.spool_id, None)
                            session.flush()
                    existing_spool_row: PrinterTraySpool | None | object = (
                        tray_rows_by_spool.get(spool.id)
                    )
                    if (
                        not newly_created
                        and existing_spool_row is None
                        and spool.id not in prefetched_spool_ids
                    ):
                        # Newly adopted spool was not in the initial prefetch set;
                        # check DB in case it was previously seated elsewhere.
                        existing_spool_row = _UNSET
                    old_slot_key = (
                        (existing_spool_row.ams_id, existing_spool_row.tray_id)
                        if isinstance(existing_spool_row, PrinterTraySpool)
                        and existing_spool_row.printer_id == printer.id
                        else None
                    )
                    seated_row, moved = self._seat_spool_in_tray(
                        session,
                        printer_id=printer.id,
                        ams_id=ams_id,
                        tray_id=tray_id,
                        spool=spool,
                        existing_row=existing_spool_row,
                    )
                    if moved:
                        if (
                            old_slot_key is not None
                            and tray_rows_by_slot.get(old_slot_key) is seated_row
                        ):
                            tray_rows_by_slot.pop(old_slot_key, None)
                        session.flush()
                    tray_rows_by_slot[slot_key] = seated_row
                    tray_rows_by_spool[spool.id] = seated_row
                    if spool.printer_id != printer.id:
                        if spool.active:
                            spool.active = False
                        spool.printer_id = printer.id
                        session.add(spool)

                    if is_active:
                        active_spool = spool

                if active_spool:
                    tray_assigned_ids = {
                        row.spool_id for row in tray_rows_by_slot.values()
                    }
                    for other in session.exec(
                        select(Spool).where(
                            Spool.printer_id == printer.id,
                            col(Spool.id) != active_spool.id,
                        )
                    ).all():
                        other.active = False
                        if other.id not in tray_assigned_ids:
                            # Legacy rows without tray coordinates keep the old
                            # unload behavior; seated trays stay loaded.
                            other.printer_id = None
                        session.add(other)
                    # Flush the unload before the new active row is written;
                    # the partial unique index checks each row as it lands.
                    session.flush()
                    active_spool.active = True
                    active_spool.printer_id = printer.id
                    session.add(active_spool)

                session.commit()
                if active_spool:
                    logger.info(
                        "AMS synced %s trays; active spool %s",
                        len(trays),
                        active_spool.id,
                    )
                return True
        except Exception as exc:
            logger.error("AMS sync failed: %s", exc)
            return False

    def _fetch_reconcile_tasks_batch(self) -> dict[str, dict] | None:
        """Fetch recent cloud tasks once for a reconcile pass.

        Returns a ``task_id -> task`` mapping when using the standard cloud
        lookup path, or ``None`` if a caller/test overrode per-task hooks
        (either on an instance or on the class). A cloud error fails fast for
        the pass instead of repeating N sequential HTTP timeouts during an
        outage.
        """
        from app.services.printer_service import printer_service

        cloud = printer_service.cloud_client
        if (
            getattr(self._fetch_cloud_task, "__func__", None)
            is not _DEFAULT_FETCH_CLOUD_TASK
            or getattr(cloud.get_task, "__func__", None) is not _DEFAULT_CLOUD_GET_TASK
        ):
            return None
        tasks_by_id: dict[str, dict] = {}
        for item in cloud.get_print_tasks(limit=100) or []:
            if not isinstance(item, dict):
                continue
            item_id = item.get("id")
            if item_id is not None:
                tasks_by_id.setdefault(str(item_id), item)
        return tasks_by_id

    def _fetch_cloud_task(self, task_id: str | None) -> dict | None:
        """Fetch the task that the printer reported, not just the newest one."""
        from app.services.printer_service import printer_service

        if task_id:
            return printer_service.cloud_client.get_task(task_id)
        return printer_service.cloud_client.get_latest_task_for_printer(self.serial)

    def _save_print_job_init(
        self, task_id: str | None = None, run_epoch: int | None = None
    ) -> None:
        """Fetch cloud data and save a PrintJob when a print starts."""
        try:
            if not self._is_run_still_active(task_id, run_epoch):
                logger.info(
                    "Skipping job init for task %s: printer is no longer running it",
                    task_id,
                )
                return

            task = self._fetch_cloud_task(task_id)
            retries = 0
            while not task and retries < TASK_LOOKUP_RETRIES:
                if not self._is_run_still_active(task_id, run_epoch):
                    return
                time.sleep(TASK_LOOKUP_DELAY)
                retries += 1
                task = self._fetch_cloud_task(task_id)
            if not task:
                logger.warning("No cloud task found on print start")
                return

            trys = 0
            maxTrys = 30
            while task.get("status") != 4 and trys < maxTrys:
                if not self._is_run_still_active(task_id, run_epoch):
                    return
                time.sleep(1)
                trys += 1
                task = self._fetch_cloud_task(task_id)
                if not task:
                    break

            if not task or task.get("status") != 4:
                logger.warning("Task %s never reached the printing state", task_id)
                return
            if trys >= maxTrys:
                # The 30th poll may be the one that reported status 4.
                logger.info("Task %s reached printing on the last poll", task_id)

            cloud_task_id = str(task.get("id"))
            self._remember_started_task(cloud_task_id)
            if task_id and cloud_task_id != task_id:
                logger.warning(
                    "Cloud returned task %s instead of %s; skipping job",
                    cloud_task_id,
                    task_id,
                )
                return

            if not self._is_run_still_active(cloud_task_id, run_epoch):
                logger.info(
                    "Skipping job init write for task %s: printer left RUNNING",
                    cloud_task_id,
                )
                return

            with Session(engine) as session:
                active_spool = self._active_spool(session)
                with self._status_lock:
                    subtask_name = self._current_status.get("subtask_name")
                title = task.get("title") or subtask_name or "Unknown"

                # A FAILED -> RUNNING retry reports the same task again. Let
                # the unique key decide; never insert a second row.
                session.execute(
                    pg_insert(PrintJob)
                    .values(
                        id=uuid.uuid4(),
                        spool_id=active_spool.id if active_spool else None,
                        filament_id=(
                            active_spool.filament_id if active_spool else None
                        ),
                        title=title,
                        cover=task.get("cover"),
                        weight=task.get("weight"),
                        duration_seconds=task.get("costTime"),
                        start_time=parse_task_datetime(task.get("startTime")),
                        status=task.get("status"),
                        bambu_task_id=cloud_task_id,
                        device_id=self.serial,
                        ams_detail_mapping=json.dumps(task.get("amsDetailMapping", [])),
                    )
                    .on_conflict_do_nothing(
                        index_elements=["device_id", "bambu_task_id"]
                    )
                )

                # Lock the row to serialize strictly with _save_print_job,
                # then re-check the run epoch before resetting finish state so
                # a late init can never re-open a finished job.
                session.exec(
                    select(PrintJob)
                    .where(PrintJob.device_id == self.serial)
                    .where(PrintJob.bambu_task_id == cloud_task_id)
                    .with_for_update()
                ).first()
                if not self._is_run_still_active(cloud_task_id, run_epoch):
                    session.commit()
                    logger.info(
                        "Skipping job init update for task %s: printer left RUNNING",
                        cloud_task_id,
                    )
                    return

                session.execute(
                    update(PrintJob)
                    .where(PrintJob.device_id == self.serial)
                    .where(PrintJob.bambu_task_id == cloud_task_id)
                    .values(
                        status=4,
                        finished_at=None,
                        finish_requested_at=None,
                        finish_attempts=0,
                        finish_state=None,
                        notified_at=None,
                    )
                )
                session.commit()
                logger.info("PrintJob saved: %s — %sg used", title, task.get("weight"))

        except Exception as e:
            logger.error(f"Failed to save print job: {e}")

    def _persist_filament_usage(
        self,
        session: Session,
        job: PrintJob,
        usage: dict[str, dict[str, float | None]],
    ) -> None:
        rows: dict[uuid.UUID, tuple[float, float | None]] = {}
        for raw_id, item in usage.items():
            try:
                filament_id = uuid.UUID(raw_id)
            except (TypeError, ValueError):
                continue
            rows[filament_id] = (
                float(item.get("weight") or 0),
                item.get("cost"),
            )
        if not rows:
            return
        # Upsert instead of delete-then-insert: a finish and a reconcile can
        # persist the same job concurrently, and the unique constraint would
        # abort the loser's status update.
        stmt = pg_insert(PrintJobFilamentUsage).values(
            [
                {
                    "id": uuid.uuid4(),
                    "print_job_id": job.id,
                    "filament_id": filament_id,
                    "weight_g": weight,
                    "cost": cost,
                }
                for filament_id, (weight, cost) in rows.items()
            ]
        )
        session.execute(
            stmt.on_conflict_do_update(
                constraint="uq_printjob_filament_usage",
                set_={
                    "weight_g": stmt.excluded.weight_g,
                    "cost": stmt.excluded.cost,
                },
            )
        )
        session.execute(
            delete(PrintJobFilamentUsage).where(
                PrintJobFilamentUsage.print_job_id == job.id,
                or_(
                    col(PrintJobFilamentUsage.filament_id).is_(None),
                    col(PrintJobFilamentUsage.filament_id).notin_(list(rows)),
                ),
            )
        )

    def _persist_fallback_usage(
        self,
        session: Session,
        job: PrintJob,
        filament_id: uuid.UUID,
        weight: float,
        cost: float | None,
    ) -> None:
        """Attribute an unmapped deduction when no usage row exists.

        Jobs closed from the persisted payload have no AMS mapping, so the
        normal usage builder never runs; without this row the grams leave the
        spool but never appear in filament statistics.
        """
        existing = session.exec(
            select(PrintJobFilamentUsage.id)
            .where(PrintJobFilamentUsage.print_job_id == job.id)
            .limit(1)
        ).first()
        if existing is not None:
            return
        usage = {str(filament_id): {"weight": weight, "cost": cost}}
        if job.filament_id is None:
            job.filament_id = filament_id
        self._persist_filament_usage(session, job, usage)

    def _filament_usage_cost(
        self,
        session: Session,
        filament_id: uuid.UUID,
        grams: float,
    ) -> float | None:
        """Price a usage row from the filament's recent spool prices."""
        recent = session.exec(
            select(Spool.price_per_kg)
            .where(Spool.filament_id == filament_id)
            .where(Spool.price_per_kg > 0)
            .order_by(desc(Spool.created_at))
            .limit(5)
        ).all()
        prices = [price for price in recent if price and price > 0]
        if not prices:
            return None
        return round((grams / 1000) * (sum(prices) / len(prices)), 2)

    @staticmethod
    def _positive_weight(value: Any) -> float | None:
        """Return a positive float gram weight, or None for invalid/non-positive values."""
        if isinstance(value, bool) or value is None:
            return None
        try:
            grams = float(value)
        except (TypeError, ValueError):
            return None
        return grams if grams > 0 else None

    @staticmethod
    def _positive_slot_weight(slot: dict) -> float:
        """Parse a positive gram weight from a mapping slot, else 0.0."""
        return BambuClient._positive_weight(slot.get("weight")) or 0.0

    def _has_chargeable_slot(
        self,
        session: Session,
        job: PrintJob,
        mapping: list[dict],
        resolved: dict[tuple[int, int], Spool],
        weight: float | None,
    ) -> bool:
        """True when at least one gram can actually be subtracted."""
        if mapping:
            for index, slot in enumerate(mapping):
                used = self._positive_slot_weight(slot)
                key = self._mapping_slot_key(slot)
                if key is None:
                    key = (-1 - index, 0)
                spool = resolved.get(key)
                if used > 0 and spool and not spool.remaining_unknown:
                    return True
            return False
        spool = session.get(Spool, job.spool_id) if job.spool_id else None
        try:
            weight_g = float(weight or 0)
        except (TypeError, ValueError):
            weight_g = 0.0
        return bool(spool and not spool.remaining_unknown and weight_g > 0)

    def _build_filament_usage(
        self,
        session: Session,
        task: dict,
        resolved_by_slot: dict[tuple[int, int], Spool],
        fallback_filament_id: uuid.UUID | None,
        fallback_weight: float | None,
    ) -> dict[str, dict[str, float | None]]:
        """Attribute the job's grams and cost to every filament it used."""
        mapping = task.get("amsDetailMapping") or []
        weights: dict[uuid.UUID, float] = {}
        if mapping:
            for index, slot in enumerate(mapping):
                used_g = self._positive_slot_weight(slot)
                if used_g <= 0:
                    continue
                key = self._mapping_slot_key(slot)
                resolved_key = key if key is not None else (-1 - index, 0)
                spool = resolved_by_slot.get(resolved_key)
                if spool and spool.filament_id:
                    weights[spool.filament_id] = (
                        weights.get(spool.filament_id, 0.0) + used_g
                    )
        elif fallback_filament_id and fallback_weight:
            try:
                fallback_g = float(fallback_weight)
            except (TypeError, ValueError):
                fallback_g = 0.0
            if fallback_g > 0:
                weights[fallback_filament_id] = fallback_g

        usage: dict[str, dict[str, float | None]] = {}
        for filament_id, grams in weights.items():
            usage[str(filament_id)] = {
                "weight": round(grams, 1),
                "cost": self._filament_usage_cost(session, filament_id, grams),
            }
        return usage

    def _save_print_job(
        self,
        task_id: str | None = None,
        observed_state: str | None = None,
        task: dict | None = None,
    ) -> None:
        """Update an existing PrintJob and deduct filament once."""
        try:
            with self._status_lock:
                gcode_state = self._current_status.get("gcode_state")
                current_task = self._task_id_from_status(self._current_status)
            if gcode_state == "RUNNING" and (
                task_id is None or current_task is None or str(task_id) == current_task
            ):
                logger.info(
                    "Ignoring finish for task %s while that task is still running",
                    task_id,
                )
                return
            if task is None:
                task = self._fetch_cloud_task(task_id)
            retries = 0
            while not task and retries < TASK_LOOKUP_RETRIES:
                time.sleep(TASK_LOOKUP_DELAY)
                retries += 1
                task = self._fetch_cloud_task(task_id)
            if not task:
                # The task list lags the printer. Closing the row now would
                # mark it finished with no weight, mapping or deduction.
                if task_id and self._was_started(task_id):
                    # The start was observed but its row insert was lost.
                    # Keep an open row so a later pass can still finish it.
                    self._ensure_open_placeholder(task_id)
                logger.warning(
                    "No cloud task for %s yet; leaving the job open for a retry",
                    task_id,
                )
                self._defer_finish(task_id, observed_state)
                return

            mapping = task.get("amsDetailMapping") or []
            with self._status_lock:
                has_ams = bool(self._current_status.get("ams"))
            if mapping and not has_ams:
                # Slot-to-spool resolution needs the tray tags. A bare
                # connect has no AMS state yet, and the tagless fallback
                # would charge an untagged roll.
                self._reconcile_on_ams = True
                logger.warning(
                    "Task %s has an AMS mapping but no AMS state yet; "
                    "finish deferred until the first report",
                    task_id,
                )
                resolved_id = task.get("id")
                self._defer_finish(
                    str(resolved_id) if resolved_id is not None else task_id,
                    observed_state,
                )
                return

            fallback_status = (
                2
                if observed_state == "FINISH"
                else 3
                if observed_state == "FAILED"
                else None
            )
            timed_out = False

            logger.info("Print finished — waiting for cloud to catch up...")

            trys = 0
            maxTrys = 30
            while task.get("status") == 4 and trys < maxTrys:
                time.sleep(1)
                trys += 1
                task = self._fetch_cloud_task(task_id)
                if not task:
                    logger.warning(
                        "Cloud task %s disappeared while waiting; leaving the job open",
                        task_id,
                    )
                    self._defer_finish(task_id, observed_state)
                    return

            if task.get("status") == 4:
                if fallback_status is None:
                    logger.warning(
                        "Task %s was still printing when polling stopped", task_id
                    )
                    return
                # The cloud is slow. Persist the printer's final state so the
                # print does not stay active forever, but do not claim the
                # deduction from a payload whose per-slot weights are still
                # partial.
                logger.warning(
                    "Task %s was still printing when polling stopped; "
                    "using printer state %s",
                    task_id,
                    observed_state,
                )
                timed_out = True
                task = {**task, "status": fallback_status}

            cloud_task_id = str(task.get("id"))
            if task_id and cloud_task_id != task_id:
                logger.warning(
                    "Cloud returned task %s instead of the finished %s; skipping",
                    cloud_task_id,
                    task_id,
                )
                return

            with Session(engine) as session:
                active_spool = self._active_spool(session)

                job = session.exec(
                    select(PrintJob)
                    .where(PrintJob.device_id == self.serial)
                    .where(PrintJob.bambu_task_id == cloud_task_id)
                    .with_for_update()
                ).first()

                if not job:
                    if not self._was_started(cloud_task_id):
                        # A bare None -> FINISH after a restart (or after the
                        # user deleted the print) must not create a phantom,
                        # fully-deducted job.
                        logger.warning(
                            "No open print job for task %s; finish ignored",
                            cloud_task_id,
                        )
                        return
                    # The start was observed but its row insert was lost.
                    # Recover the row and deduct normally.
                    logger.info(
                        "Recovering the missing start row for task %s",
                        cloud_task_id,
                    )
                    session.execute(
                        pg_insert(PrintJob)
                        .values(
                            id=uuid.uuid4(),
                            title=task.get("title") or "Unknown",
                            bambu_task_id=cloud_task_id,
                            device_id=self.serial or "",
                        )
                        .on_conflict_do_nothing(
                            index_elements=["device_id", "bambu_task_id"]
                        )
                    )
                    job = session.exec(
                        select(PrintJob)
                        .where(PrintJob.device_id == self.serial)
                        .where(PrintJob.bambu_task_id == cloud_task_id)
                        .with_for_update()
                    ).one()

                job.title = task.get("title") or job.title or "Unknown"
                if task.get("cover") is not None:
                    job.cover = task.get("cover")
                if task.get("weight") is not None:
                    job.weight = task.get("weight")
                if task.get("costTime") is not None:
                    job.duration_seconds = task.get("costTime")
                first_finish = job.finished_at is None
                job.start_time = (
                    parse_task_datetime(task.get("startTime")) or job.start_time
                )
                job.finished_at = (
                    parse_task_datetime(task.get("endTime"))
                    or job.finished_at
                    or datetime.now(UTC)
                )
                if task.get("status") is not None:
                    job.status = task.get("status")
                # Decide from the stored row, before the finish payload can
                # replace its mapping. Otherwise a legacy row with a two-slot
                # stored mapping could look single-slot and charge the start
                # spool.
                preserved_finish_state = (
                    job.finish_state
                    if job.finish_state in ("ABANDONED", "LEGACY")
                    else None
                )
                identity_unknown = (
                    preserved_finish_state is not None
                    and not self._has_reliable_identity(job)
                )
                mapping = task.get("amsDetailMapping")
                if mapping and not identity_unknown:
                    # Once the identity is declared unusable, a later payload
                    # must not replace the evidence the migration saw.
                    job.ams_detail_mapping = json.dumps(mapping)
                job.finish_requested_at = None
                job.finish_attempts = 0
                # A late finish must not erase a terminal retry marker. The
                # marker is restored below unless this pass deducts, and a
                # real new run clears it through _clear_finish_request.
                job.finish_state = None
                deducted = job.filament_deducted_at is not None

                # Keep the spool and filament written at start; AMS slots
                # already charged their own spools. Only fill blanks on the
                # first finish: a deferred retry must never attach the roll
                # that happens to be loaded hours later.
                if first_finish and not timed_out:
                    if job.spool_id is None and active_spool:
                        job.spool_id = active_spool.id
                    if job.filament_id is None and active_spool:
                        job.filament_id = active_spool.filament_id

                if task.get("weight") and job.filament_id:
                    recent_spools = session.exec(
                        select(Spool)
                        .where(Spool.filament_id == job.filament_id)
                        .where(Spool.price_per_kg > 0)
                        .order_by(desc(Spool.created_at))
                        .limit(5)
                    ).all()

                    prices = [
                        s.price_per_kg
                        for s in recent_spools
                        if s.price_per_kg and s.price_per_kg > 0
                    ]
                    if prices:
                        avg_price = sum(prices) / len(prices)
                        estimated_cost = round((task["weight"] / 1000) * avg_price, 2)
                        job.estimated_cost = estimated_cost
                        logger.info(
                            f"Estimated cost: €{estimated_cost} (avg €{avg_price}/kg)"
                        )

                job.bambu_task_id = cloud_task_id
                job.device_id = self.serial
                session.add(job)

                resolved_spools: dict[tuple[int, int], Spool] = {}
                deleted: set[tuple[int, int]] = set()
                missing: set[tuple[int, int]] = set()
                weighted: set[tuple[int, int]] = set()
                unknown = False
                can_deduct = (
                    not timed_out
                    and not identity_unknown
                    and not deducted
                    and preserved_finish_state != "ABANDONED"
                )
                if preserved_finish_state == "ABANDONED":
                    logger.warning(
                        "Not deducting task %s: its deduction was abandoned",
                        cloud_task_id,
                    )
                if not mapping and job.spool_id is None:
                    # Nothing was recorded at start, so there is no roll to
                    # charge. Leave the job unclaimed instead of marking a
                    # deduction that never happened.
                    can_deduct = False
                    logger.warning(
                        "Unmapped finish for task %s has no recorded start "
                        "spool; leaving the deduction unclaimed",
                        cloud_task_id,
                    )
                if mapping:
                    has_persisted = bool(job.deduction_spools)
                    resolved_spools = self._load_deduction_spools(session, job)
                    recorded = self._recorded_slot_keys(job)
                    deleted = recorded - set(resolved_spools)
                    if deleted:
                        logger.warning(
                            "Some rolls recorded for task %s are gone; "
                            "charging the surviving rolls",
                            cloud_task_id,
                        )
                    if identity_unknown and not has_persisted:
                        # The rolls loaded at finish were never recorded.
                        # Resolving the historical slots against today's
                        # trays would charge replacement rolls, so leave the
                        # deduction unclaimed and keep the terminal marker.
                        can_deduct = False
                        logger.info(
                            "Not deducting task %s: its original rolls were "
                            "never recorded",
                            cloud_task_id,
                        )
                    elif preserved_finish_state == "ABANDONED":
                        weighted = self._weighted_slot_keys(mapping or [])
                        missing = weighted - set(resolved_spools) - deleted
                        can_deduct = False
                    else:
                        if not resolved_spools and not has_persisted:
                            ams, vt_tray, tray_now = self._ams_snapshot()
                            if not ams or not self._sync_ams_trays(
                                ams,
                                self._ams_signature_for(
                                    ams, vt_tray=vt_tray, tray_now=tray_now
                                ),
                                vt_tray,
                                tray_now,
                            ):
                                can_deduct = False
                                logger.warning(
                                    "AMS sync did not complete for task %s; "
                                    "leaving the deduction for a retry",
                                    cloud_task_id,
                                )
                            else:
                                # _sync_ams_trays committed a fresh remaining
                                # weight in another session; keep our job
                                # writes, then reload the spools before
                                # deducting.
                                session.flush()
                                session.expire_all()
                                resolved_spools = self._resolve_mapping_spools(
                                    session, task
                                )
                                if len(mapping) == 1 and job.spool_id:
                                    # One slot means the spool recorded at
                                    # start is authoritative; a late finish
                                    # may already see a swapped tray.
                                    key = self._mapping_slot_key(mapping[0]) or (
                                        -1,
                                        0,
                                    )
                                    preferred = session.get(Spool, job.spool_id)
                                    if preferred:
                                        resolved_spools = {key: preferred}
                                if resolved_spools:
                                    job.deduction_spools = json.dumps(
                                        {
                                            f"{ams_id}:{slot_id}": str(spool.id)
                                            for (ams_id, slot_id), spool in (
                                                resolved_spools.items()
                                            )
                                        }
                                    )
                        elif has_persisted and not resolved_spools:
                            weighted = self._weighted_slot_keys(mapping or [])
                            if not weighted <= deleted:
                                # Some slots were never recorded and there is
                                # no surviving roll to charge them from.
                                can_deduct = False
                                logger.warning(
                                    "The spools recorded for task %s are "
                                    "gone and other slots were never "
                                    "recorded; leaving the deduction "
                                    "unclaimed",
                                    cloud_task_id,
                                )

                        weighted = self._weighted_slot_keys(mapping or [])
                        missing = weighted - set(resolved_spools) - deleted
                        if missing and can_deduct:
                            logger.warning(
                                "AMS slot(s) for task %s were never recorded; "
                                "recording gaps instead of charging a later "
                                "tray",
                                cloud_task_id,
                            )
                        unknown = any(
                            resolved_spools[key].remaining_unknown
                            for key in weighted
                            if key in resolved_spools
                        )
                        if unknown:
                            can_deduct = False
                            logger.warning(
                                "AMS slot(s) for task %s have unknown weight; "
                                "leaving the deduction for a retry",
                                cloud_task_id,
                            )

                if can_deduct and not self._has_chargeable_slot(
                    session,
                    job,
                    mapping or [],
                    resolved_spools,
                    task.get("weight") or job.weight,
                ):
                    can_deduct = False
                    logger.warning(
                        "Task %s has no chargeable weight; leaving the "
                        "deduction unclaimed",
                        cloud_task_id,
                    )

                usage: dict[str, dict[str, float | None]] = {}
                if not mapping:
                    usage = self._build_filament_usage(
                        session,
                        task,
                        {},
                        job.filament_id,
                        task.get("weight") or job.weight,
                    )
                    if usage:
                        primary = max(usage, key=lambda key: usage[key]["weight"] or 0)
                        job.filament_id = uuid.UUID(primary)
                        total_cost = sum(item["cost"] or 0 for item in usage.values())
                        if total_cost:
                            job.estimated_cost = round(total_cost, 2)
                elif not can_deduct:
                    if not unknown and weighted and weighted <= set(resolved_spools):
                        usage = self._build_filament_usage(
                            session,
                            task,
                            resolved_spools,
                            job.filament_id,
                            task.get("weight") or job.weight,
                        )
                    if usage:
                        primary = max(usage, key=lambda key: usage[key]["weight"] or 0)
                        job.filament_id = uuid.UUID(primary)
                        total_cost = sum(item["cost"] or 0 for item in usage.values())
                        if total_cost:
                            job.estimated_cost = round(total_cost, 2)

                if not can_deduct:
                    logger.warning(
                        "Left the filament deduction for task %s unclaimed",
                        cloud_task_id,
                    )
                elif mapping:
                    result = self._claim_and_deduct_mapped_slots(
                        session, job, mapping, resolved_spools
                    )
                    if result is None:
                        can_deduct = False
                        logger.warning(
                            "AMS slot(s) for task %s have unknown weight; "
                            "leaving the deduction for a retry",
                            cloud_task_id,
                        )
                    else:
                        slots_ok, charged_keys = result
                        if not slots_ok:
                            can_deduct = False
                            logger.warning(
                                "Task %s has no chargeable slot; leaving the "
                                "deduction unclaimed",
                                cloud_task_id,
                            )
                        else:
                            charged_resolved = {
                                key: resolved_spools[key]
                                for key in charged_keys
                                if key in resolved_spools
                            }
                            usage = self._build_filament_usage(
                                session,
                                task,
                                charged_resolved,
                                job.filament_id,
                                task.get("weight") or job.weight,
                            )
                            if usage:
                                primary = max(
                                    usage,
                                    key=lambda key: usage[key]["weight"] or 0,
                                )
                                job.filament_id = uuid.UUID(primary)
                                total_cost = sum(
                                    item["cost"] or 0 for item in usage.values()
                                )
                                if total_cost:
                                    job.estimated_cost = round(total_cost, 2)
                            if self._claim_filament_deduction(session, job.id):
                                # Only claim attribution when stock moves.
                                if usage:
                                    self._persist_filament_usage(session, job, usage)
                                deducted = True
                            else:
                                logger.info(
                                    "Skipped deduction for task %s: already claimed",
                                    cloud_task_id,
                                )
                                session.rollback()
                                return
                    if not can_deduct:
                        logger.warning(
                            "Left the filament deduction for task %s unclaimed",
                            cloud_task_id,
                        )
                else:
                    effective_weight = self._positive_weight(
                        task.get("weight") or job.weight
                    )
                    locked_spool = (
                        session.exec(
                            select(Spool)
                            .where(Spool.id == job.spool_id)
                            .with_for_update()
                            .execution_options(populate_existing=True)
                        ).first()
                        if job.spool_id
                        else None
                    )
                    if (
                        not locked_spool
                        or locked_spool.remaining_unknown
                        or effective_weight is None
                    ):
                        logger.warning(
                            "Left the filament deduction for task %s unclaimed",
                            cloud_task_id,
                        )
                    elif self._claim_filament_deduction(session, job.id):
                        # Only claim attribution when stock actually moves.
                        if usage:
                            self._persist_filament_usage(session, job, usage)
                        self._deduct_filament_from_spools(
                            session,
                            task,
                            resolved_spools or None,
                            job.spool_id,
                            fallback_weight=job.weight,
                        )
                        deducted = True
                    else:
                        logger.info(
                            "Skipped deduction for task %s: already claimed",
                            cloud_task_id,
                        )

                if preserved_finish_state == "ABANDONED" or (
                    not deducted and preserved_finish_state
                ):
                    job.finish_state = preserved_finish_state

                self._stale_job_counts.pop(cloud_task_id, None)
                notify_claimed = False
                if first_finish and job.status in (2, 3):
                    claim = session.execute(
                        update(PrintJob)
                        .where(PrintJob.id == job.id)
                        .where(col(PrintJob.notified_at).is_(None))
                        .values(notified_at=datetime.now(UTC))
                    )
                    notify_claimed = claim.rowcount == 1
                session.commit()
                if notify_claimed:
                    notify_print_finished(title=job.title, failed=job.status == 3)
                logger.info(
                    "PrintJob saved: %s — %sg used",
                    job.title,
                    task.get("weight"),
                )

        except Exception as e:
            logger.error(f"Failed to save print job: {e}")

    def _claim_filament_deduction(self, session: Session, job_id: uuid.UUID) -> bool:
        """Atomically claim the single filament deduction for a job."""
        result = session.execute(
            update(PrintJob)
            .where(
                PrintJob.id == job_id,
                PrintJob.filament_deducted_at.is_(None),
            )
            .values(filament_deducted_at=datetime.now(UTC))
        )
        return result.rowcount == 1

    def _claim_and_deduct_mapped_slots(
        self,
        session: Session,
        job: PrintJob,
        mapping: list[dict],
        resolved: dict[tuple[int, int], Spool],
    ) -> tuple[bool, set[tuple[int, int]]] | None:
        """Claim each mapped slot once and deduct only its recorded roll.

        Returns ``None`` when a resolved roll still has unknown weight and the
        whole deduction must be deferred. Otherwise returns ``(ok, charged)``
        where ``ok`` is true once every weighted slot has a claim row and at
        least one slot is charged.
        """
        slot_weights: dict[tuple[int, int], float] = {}
        for index, slot in enumerate(mapping):
            grams = self._positive_slot_weight(slot)
            if grams <= 0:
                continue
            key = self._mapping_slot_key(slot)
            resolved_key = key if key is not None else (-1 - index, 0)
            slot_weights[resolved_key] = slot_weights.get(resolved_key, 0.0) + grams
        if not slot_weights:
            return False, set()

        existing = {
            (claim.ams_id, claim.slot_id): claim
            for claim in session.exec(
                select(PrintJobSlotClaim).where(
                    PrintJobSlotClaim.print_job_id == job.id
                )
            ).all()
        }
        weighted = set(slot_weights)

        locked_spools: dict[tuple[int, int], Spool] = {}
        existing_charged = {
            key
            for key in weighted
            if key in existing and existing[key].status == "charged"
        }
        candidate_keys = [
            key for key in slot_weights if key in resolved and key not in existing
        ]
        spool_ids = sorted({resolved[key].id for key in candidate_keys})
        locked_by_id: dict[uuid.UUID, Spool] = {}
        if spool_ids:
            for locked in session.exec(
                select(Spool)
                .where(col(Spool.id).in_(spool_ids))
                .order_by(col(Spool.id).asc())
                .with_for_update()
                .execution_options(populate_existing=True)
            ).all():
                locked_by_id[locked.id] = locked
        for key in candidate_keys:
            locked = locked_by_id.get(resolved[key].id)
            if locked is None:
                continue
            if locked.remaining_unknown:
                return None
            locked_spools[key] = locked

        if not locked_spools and not existing_charged:
            return False, set()

        now = datetime.now(UTC)
        savepoint = session.begin_nested()
        for key, grams in slot_weights.items():
            if key in existing:
                continue
            if key in locked_spools:
                locked = locked_spools[key]
                claim_id = session.execute(
                    pg_insert(PrintJobSlotClaim)
                    .values(
                        id=uuid.uuid4(),
                        print_job_id=job.id,
                        ams_id=key[0],
                        slot_id=key[1],
                        spool_id=locked.id,
                        weight_g=grams,
                        status="charged",
                        claimed_at=now,
                    )
                    .on_conflict_do_nothing(constraint="uq_printjob_slot_claim")
                    .returning(PrintJobSlotClaim.id)
                ).scalar_one_or_none()
                if claim_id is not None:
                    self._subtract_spool_weight(session, locked, grams)
            else:
                session.execute(
                    pg_insert(PrintJobSlotClaim)
                    .values(
                        id=uuid.uuid4(),
                        print_job_id=job.id,
                        ams_id=key[0],
                        slot_id=key[1],
                        spool_id=None,
                        weight_g=grams,
                        status="gap",
                        claimed_at=now,
                    )
                    .on_conflict_do_nothing(constraint="uq_printjob_slot_claim")
                )

        claims = session.exec(
            select(PrintJobSlotClaim).where(PrintJobSlotClaim.print_job_id == job.id)
        ).all()
        claimed_keys = {(claim.ams_id, claim.slot_id) for claim in claims}
        charged_keys = {
            (claim.ams_id, claim.slot_id)
            for claim in claims
            if claim.status == "charged" and (claim.ams_id, claim.slot_id) in weighted
        }
        slots_ok = weighted <= claimed_keys and bool(charged_keys)
        if slots_ok:
            savepoint.commit()
        else:
            savepoint.rollback()
        return slots_ok, charged_keys

    def _spool_for_ams_slot(
        self,
        session: Session,
        printer_id: uuid.UUID | None,
        slot: dict,
        used_spool_ids: set[uuid.UUID],
        filament_id: str | None,
        filament_type: str | None,
        *,
        ams_trays_by_slot: dict[tuple[int, int], dict] | None = None,
        spools_by_tag: dict[str, Spool] | None = None,
        assignments_by_slot: dict[tuple[int, int], PrinterTraySpool] | None = None,
        spools_by_id: dict[uuid.UUID, Spool] | None = None,
    ) -> Spool | None:
        """Resolve an AMS mapping entry to the spool loaded in that tray."""
        ams_id = slot.get("amsId")
        if ams_id is None:
            ams_id = slot.get("ams")
        slot_id = slot.get("slotId")
        if slot_id is None:
            slot_id = slot.get("slot")

        untagged_tray = False
        if ams_id is not None and slot_id is not None:
            try:
                slot_coords: tuple[int, int] | None = (int(ams_id), int(slot_id))
            except (TypeError, ValueError):
                slot_coords = None
            if slot_coords is not None:
                matched_tray: dict | None = None
                if ams_trays_by_slot is not None:
                    matched_tray = ams_trays_by_slot.get(slot_coords)
                else:
                    with self._status_lock:
                        ams_block = self._current_status.get("ams") or {}
                    # The real MQTT payload nests the units under ``ams.ams``;
                    # the flat list form is kept for older callers and tests.
                    units = (
                        ams_block.get("ams", [])
                        if isinstance(ams_block, dict)
                        else ams_block
                    )
                    ams_id_wanted, slot_id_wanted = slot_coords
                    for unit in units or []:
                        try:
                            unit_id = int(unit.get("id"))
                        except (TypeError, ValueError):
                            continue
                        if unit_id != ams_id_wanted:
                            continue
                        for tray in unit.get("tray", []) or []:
                            try:
                                tray_id = int(tray.get("id"))
                            except (TypeError, ValueError):
                                continue
                            if tray_id == slot_id_wanted:
                                matched_tray = tray
                                break
                        if matched_tray is not None:
                            break
                if matched_tray is not None:
                    tag = self._real_tag(matched_tray.get("tag_uid"))
                    if tag:
                        spool = (
                            spools_by_tag.get(tag)
                            if spools_by_tag is not None
                            else session.exec(
                                select(Spool).where(Spool.tag_uid == tag)
                            ).first()
                        )
                        if spool and spool.id not in used_spool_ids:
                            return spool
                        # A tagged tray names one physical roll. If it is
                        # missing or already claimed, do not charge another.
                        return None
                    untagged_tray = True

        if printer_id is not None and ams_id is not None and slot_id is not None:
            try:
                tray_ams_id: int | None = int(ams_id)
                tray_slot_id: int | None = int(slot_id)
            except (TypeError, ValueError):
                tray_ams_id = None
                tray_slot_id = None
            if tray_ams_id is not None and tray_slot_id is not None:
                assignment = (
                    assignments_by_slot.get((tray_ams_id, tray_slot_id))
                    if assignments_by_slot is not None
                    else session.exec(
                        select(PrinterTraySpool).where(
                            PrinterTraySpool.printer_id == printer_id,
                            PrinterTraySpool.ams_id == tray_ams_id,
                            PrinterTraySpool.tray_id == tray_slot_id,
                        )
                    ).first()
                )
                if assignment is not None:
                    spool = (
                        spools_by_id.get(assignment.spool_id)
                        if spools_by_id is not None
                        else session.get(Spool, assignment.spool_id)
                    )
                    if (
                        spool is not None
                        and spool.id not in used_spool_ids
                        and not (untagged_tray and self._real_tag(spool.tag_uid))
                    ):
                        return spool
                    # The slot names one physical roll; do not charge another
                    # roll because this one was already claimed or replaced.
                    return None

        if printer_id:
            assigned_spools = select(PrinterTraySpool.spool_id).where(
                PrinterTraySpool.printer_id == printer_id,
                PrinterTraySpool.ams_id >= 0,
            )
            query = (
                select(Spool)
                .join(Filament, Spool.filament_id == Filament.id)
                .where(Spool.printer_id == printer_id)
                .where(col(Spool.remaining_unknown).is_(False))
                .where(col(Spool.tag_uid).is_(None))
                .where(col(Spool.id).not_in(assigned_spools))
                .order_by(
                    col(Spool.active).desc(),
                    col(Spool.created_at).asc(),
                )
            )
            if used_spool_ids:
                query = query.where(col(Spool.id).not_in(used_spool_ids))
            if filament_id:
                # Match every colour that shares this preset, not one filament.
                query = query.where(Filament.bambu_info_idx == filament_id)
            elif filament_type:
                query = query.where(
                    func.lower(Filament.material) == filament_type.lower()
                )
            spool = session.exec(query).first()
            if spool:
                return spool
            if filament_id or filament_type:
                # The slot names a filament; do not charge an unrelated roll.
                return None

        active_spool = self._active_spool(session)
        if (
            active_spool
            and active_spool.id not in used_spool_ids
            and not active_spool.remaining_unknown
        ):
            if untagged_tray and self._real_tag(active_spool.tag_uid):
                return None
            if printer_id is not None and ams_id is not None and slot_id is not None:
                active_tray = session.exec(
                    select(PrinterTraySpool).where(
                        PrinterTraySpool.printer_id == printer_id,
                        PrinterTraySpool.spool_id == active_spool.id,
                        PrinterTraySpool.ams_id >= 0,
                    )
                ).first()
                if active_tray is not None:
                    return None
            if not (filament_id or filament_type):
                return active_spool
            filament = (
                session.get(Filament, active_spool.filament_id)
                if active_spool.filament_id
                else None
            )
            if filament and (
                (filament_id and filament.bambu_info_idx == filament_id)
                or (
                    not filament_id
                    and filament_type
                    and filament.material.lower() == filament_type.lower()
                )
            ):
                return active_spool
        return None

    @staticmethod
    def _mapping_slot_key(slot: dict) -> tuple[int, int] | None:
        ams_id = slot.get("amsId")
        if ams_id is None:
            ams_id = slot.get("ams")
        slot_id = slot.get("slotId")
        if slot_id is None:
            slot_id = slot.get("slot")
        try:
            return (int(ams_id), int(slot_id))
        except (TypeError, ValueError):
            return None

    @classmethod
    def _weighted_slot_keys(cls, mapping: list[dict]) -> set[tuple[int, int]]:
        keys: set[tuple[int, int]] = set()
        for index, slot in enumerate(mapping):
            if cls._positive_slot_weight(slot) <= 0:
                continue
            key = cls._mapping_slot_key(slot)
            keys.add(key if key is not None else (-1 - index, 0))
        return keys

    def _resolve_mapping_spools(
        self, session: Session, task: dict
    ) -> dict[tuple[int, int], Spool]:
        """Resolve the mapped slots against the AMS state at finish time."""
        mapping = task.get("amsDetailMapping", []) or []
        weighted_slots: list[tuple[tuple[int, int], dict, float]] = []
        for index, slot in enumerate(mapping):
            used_g = self._positive_slot_weight(slot)
            if used_g <= 0:
                continue
            key = self._mapping_slot_key(slot)
            resolved_key = key if key is not None else (-1 - index, 0)
            weighted_slots.append((resolved_key, slot, used_g))
        if not weighted_slots:
            return {}

        printer = session.exec(
            select(Printer).where(Printer.serial == self.serial)
        ).first()
        printer_id = printer.id if printer else None

        with self._status_lock:
            ams_block = self._current_status.get("ams") or {}
        units = ams_block.get("ams", []) if isinstance(ams_block, dict) else ams_block
        ams_trays_by_slot: dict[tuple[int, int], dict] = {}
        for unit in units or []:
            try:
                unit_id = int(unit.get("id"))
            except (TypeError, ValueError):
                continue
            for tray in unit.get("tray", []) or []:
                try:
                    tray_id = int(tray.get("id"))
                except (TypeError, ValueError):
                    continue
                ams_trays_by_slot.setdefault((unit_id, tray_id), tray)

        tags = {
            tag
            for tray in ams_trays_by_slot.values()
            if (tag := self._real_tag(tray.get("tag_uid")))
        }
        spools_by_tag: dict[str, Spool] = {}
        if tags:
            for sp in session.exec(
                select(Spool).where(col(Spool.tag_uid).in_(tags))
            ).all():
                if sp.tag_uid is not None:
                    spools_by_tag[sp.tag_uid] = sp

        assignments_by_slot: dict[tuple[int, int], PrinterTraySpool] = {}
        spools_by_id: dict[uuid.UUID, Spool] = {}
        if printer_id is not None:
            assignments_by_slot = {
                (row.ams_id, row.tray_id): row
                for row in session.exec(
                    select(PrinterTraySpool).where(
                        PrinterTraySpool.printer_id == printer_id
                    )
                ).all()
            }
            assigned_spool_ids = {row.spool_id for row in assignments_by_slot.values()}
            if assigned_spool_ids:
                spools_by_id = {
                    sp.id: sp
                    for sp in session.exec(
                        select(Spool).where(col(Spool.id).in_(assigned_spool_ids))
                    ).all()
                }

        used_spool_ids: set[uuid.UUID] = set()
        resolved: dict[tuple[int, int], Spool] = {}
        for resolved_key, slot, used_g in weighted_slots:
            if resolved_key in resolved:
                continue
            spool = self._spool_for_ams_slot(
                session,
                printer_id,
                slot,
                used_spool_ids,
                slot.get("filamentId"),
                slot.get("filamentType"),
                ams_trays_by_slot=ams_trays_by_slot,
                spools_by_tag=spools_by_tag,
                assignments_by_slot=assignments_by_slot,
                spools_by_id=spools_by_id,
            )
            if not spool:
                logger.warning(
                    "No matching spool for slot %s (%s); skipped %sg",
                    slot,
                    slot.get("filamentType"),
                    used_g,
                )
                continue
            used_spool_ids.add(spool.id)
            resolved[resolved_key] = spool
        return resolved

    def _has_reliable_identity(self, job: PrintJob) -> bool:
        """True when the finish recorded enough to charge the right rolls.

        A start spool only identifies the roll for an unmapped or single-slot
        print. A multi-slot mapping needs the per-slot map saved at finish.
        """
        if job.deduction_spools:
            return True
        if job.spool_id is None:
            return False
        try:
            mapping = json.loads(job.ams_detail_mapping or "[]")
        except json.JSONDecodeError:
            return False
        return isinstance(mapping, list) and len(mapping) <= 1

    def _recorded_slot_keys(self, job: PrintJob) -> set[tuple[int, int]]:
        """Return the slot keys persisted at finish, even if the spools are gone."""
        if not job.deduction_spools:
            return set()
        try:
            raw = json.loads(job.deduction_spools)
        except json.JSONDecodeError:
            return set()
        if not isinstance(raw, dict):
            return set()
        keys: set[tuple[int, int]] = set()
        for key in raw:
            try:
                ams_id, slot_id = (int(part) for part in str(key).split(":"))
            except (TypeError, ValueError):
                continue
            keys.add((ams_id, slot_id))
        return keys

    def _load_deduction_spools(
        self, session: Session, job: PrintJob
    ) -> dict[tuple[int, int], Spool]:
        """Load the spool ids persisted at finish, ignoring deleted rows."""
        if not job.deduction_spools:
            return {}
        try:
            raw = json.loads(job.deduction_spools)
        except json.JSONDecodeError:
            return {}
        if not isinstance(raw, dict):
            return {}
        parsed_slots: list[tuple[tuple[int, int], uuid.UUID]] = []
        for key, value in raw.items():
            try:
                ams_id, slot_id = (int(part) for part in str(key).split(":"))
                spool_id = uuid.UUID(str(value))
            except (TypeError, ValueError):
                continue
            parsed_slots.append(((ams_id, slot_id), spool_id))
        if not parsed_slots:
            return {}
        spool_ids = {spool_id for _, spool_id in parsed_slots}
        spools_by_id = {
            spool.id: spool
            for spool in session.exec(
                select(Spool).where(col(Spool.id).in_(spool_ids))
            ).all()
        }
        resolved: dict[tuple[int, int], Spool] = {}
        for slot_key, spool_id in parsed_slots:
            spool = spools_by_id.get(spool_id)
            if spool is not None:
                resolved[slot_key] = spool
        return resolved

    def _subtract_spool_weight(
        self, session: Session, spool: Spool, grams: float
    ) -> None:
        """Atomically subtract grams so a concurrent AMS sync is not lost."""
        session.execute(
            update(Spool)
            .where(Spool.id == spool.id)
            .values(
                remaining_g=func.greatest(0, Spool.remaining_g - grams),
                last_used_at=datetime.now(UTC),
            )
        )
        session.expire(spool)

    def _deduct_filament_from_spools(
        self,
        session: Session,
        task: dict,
        resolved_by_slot: dict[tuple[int, int], Spool] | None = None,
        preferred_spool_id: uuid.UUID | None = None,
        fallback_weight: float | None = None,
    ) -> None:
        """Deduct filament usage per color slot from the correct spools.

        Falls back to deducting from the active spool if mapping is unavailable.
        """
        ams_mapping = task.get("amsDetailMapping", []) or []
        if not ams_mapping:
            effective_weight = self._positive_weight(
                task.get("weight") or fallback_weight
            )
            # An unmapped print must charge the spool recorded at start,
            # not whichever spool is active when the finish arrives.
            spool = (
                session.exec(
                    select(Spool)
                    .where(Spool.id == preferred_spool_id)
                    .with_for_update()
                    .execution_options(populate_existing=True)
                ).first()
                if preferred_spool_id
                else None
            )
            if spool and effective_weight is not None and not spool.remaining_unknown:
                self._subtract_spool_weight(session, spool, effective_weight)
                logger.info(f"Deducted {effective_weight}g from spool {spool.id}")
            elif not preferred_spool_id:
                logger.warning(
                    "Unmapped finish has no recorded start spool; skipped %sg",
                    effective_weight or 0,
                )
            return

        if resolved_by_slot is None:
            resolved_by_slot = self._resolve_mapping_spools(session, task)

        for index, slot in enumerate(ams_mapping):
            used_g = slot.get("weight", 0)
            if not used_g:
                continue
            key = self._mapping_slot_key(slot)
            resolved_key = key if key is not None else (-1 - index, 0)
            spool = resolved_by_slot.get(resolved_key)
            if not spool:
                logger.warning(
                    "No matching spool for slot %s (%s); skipped %sg",
                    slot,
                    slot.get("filamentType"),
                    used_g,
                )
                continue
            if spool.remaining_unknown:
                logger.info(
                    "Skipped %sg deduction: spool %s has unknown weight",
                    used_g,
                    spool.id,
                )
                continue
            self._subtract_spool_weight(session, spool, used_g)
            logger.info(
                "Deducted %sg (%s) from spool %s",
                used_g,
                slot.get("filamentType"),
                spool.id,
            )

    def _handle_info_update(self, info_data: dict) -> None:
        """Handle firmware version info."""
        command = info_data.get("command")
        logger.debug(f"Info update: command={command}")
        if command == "get_version":
            modules = info_data.get("module", [])
            for m in modules:
                if m.get("name") == "ota":
                    logger.info(f"Firmware version: {m.get('sw_ver')}")

    def _handle_event(self, event_data: dict) -> None:
        """Handle cloud MQTT events (printer online/offline)."""
        event = event_data.get("event")
        if event == "client.connected":
            logger.info("Printer came online")
            self._connected = True
            self._last_seen = time.monotonic()
            self._publish(PUSH_ALL)
        elif event == "client.disconnected":
            logger.info("Printer went offline")
            self._connected = False

    def pause_print(self) -> bool:
        return self._publish(PAUSE)

    def resume_print(self) -> bool:
        return self._publish(RESUME)

    def stop_print(self) -> bool:
        return self._publish(STOP)

    def _publish(self, payload: dict) -> bool:
        if not self.client:
            return False
        topic = f"device/{self.serial}/request"
        result = self.client.publish(topic, json.dumps(payload))
        if result.rc == 0:
            logger.debug(f"Published to {topic}: {payload}")
            return True
        logger.error(f"Failed to publish to {topic}")
        return False

    def get_status(self) -> dict:
        """Return the latest known printer status.

        With a cloud connection the MQTT client stays connected to Bambu's
        broker even while the printer is offline, so a printer that has not
        sent a report for three minutes is reported as offline.

        Returns a shallow copy over the immutable status snapshot: callers
        may mutate top-level keys freely, while nested dicts (e.g. ``ams``
        and ``vt_tray``) are read-only snapshots replaced wholesale on new
        MQTT reports.
        """
        with self._status_lock:
            snap = self._current_status
            connected = self._connected
            last_seen = self._last_seen
            reauth_required = self._reauth_required
        if connected and last_seen is not None and time.monotonic() - last_seen > 180:
            connected = False
        if not snap:
            return {
                "connected": connected,
                "status": "no_data",
                "reauth_required": reauth_required,
            }
        return {
            **snap,
            "connected": connected,
            "reauth_required": reauth_required,
        }


_DEFAULT_FETCH_CLOUD_TASK = BambuClient._fetch_cloud_task
_DEFAULT_CLOUD_GET_TASK = BambuCloudClient.get_task
