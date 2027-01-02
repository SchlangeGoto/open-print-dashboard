import logging
import threading
import time

from sqlmodel import Session

from app import crud
from app.core.config import settings
from app.core.db import engine
from app.core.demo_seed import demo_printer_status, demo_printer_statuses
from app.core.store import get_cloud_token, save_cloud_credentials, save_cloud_token
from app.models import Printer
from app.services.bambu_client import BambuClient
from app.services.bambu_cloud import BambuCloudClient

logger = logging.getLogger("uvicorn.error")


class PrinterService:
    def __init__(self, cloud_client: BambuCloudClient) -> None:
        self.clients: dict[str, BambuClient] = {}
        self.cloud_client = cloud_client
        # ``clients`` is touched from request threads and the MQTT threads.
        # Only the dict operations are guarded; connecting happens outside the
        # lock because it can block on the network.
        self._lock = threading.Lock()
        # Bambu login and sign-out must not interleave. A sign-out that lands
        # while a login request is in flight must either run before or after
        # it, never halfway through.
        self._auth_lock = threading.RLock()
        self._reconnect_timers: dict[str, threading.Timer] = {}
        # Only one automatic re-login may run at a time. A token that Bambu
        # rejects right after a successful login means the account needs a
        # human, so do not loop on the login endpoint.
        self._reauth_condition = threading.Condition()
        self._reauthing = False
        self._last_reauth_ok = False
        self._last_reauth_at: float | None = None
        self._reauth_cooldown = 60.0
        # Serialize connects per printer and cancel a connect that loses a
        # race with disconnect()/reload_printer().
        self._connecting: set[str] = set()
        self._connect_epochs: dict[str, int] = {}
        self._reconnect_pending: set[str] = set()

    def get_token(self) -> str | None:
        return self.cloud_client.token

    def auth_lock(self) -> threading.RLock:
        """Serialize login, verification and sign-out for this account."""
        return self._auth_lock

    def login(
        self,
        code: str | None = None,
        *,
        email: str | None = None,
        password: str | None = None,
    ) -> None:
        if email is None and password is None:
            self.cloud_client.login(code)
        else:
            self.cloud_client.login(code, email=email, password=password)
        self.save_token()
        self.save_credentials()
        # A fresh token is needed by the cloud MQTT clients, so reconnect
        # anything that was configured before the login.
        self.reload()

    def save_token(self) -> None:
        if self.cloud_client.token:
            save_cloud_token(self.cloud_client.token)

    def save_credentials(self) -> None:
        if self.cloud_client.email and self.cloud_client.password:
            save_cloud_credentials(self.cloud_client.email, self.cloud_client.password)

    def reauthenticate(self) -> bool:
        """Log in again with the persisted Bambu Cloud credentials.

        Called by an MQTT client whose token was rejected. Concurrent callers
        share one login attempt instead of sending duplicate requests. A
        second attempt within the cooldown returns False so a token that Bambu
        keeps rejecting surfaces as "re-login required" instead of looping.
        """
        with self._reauth_condition:
            if self._reauthing:
                self._reauth_condition.wait_for(lambda: not self._reauthing, timeout=60)
                return self._last_reauth_ok
            if (
                self._last_reauth_at is not None
                and time.monotonic() - self._last_reauth_at < self._reauth_cooldown
            ):
                return False
            self._reauthing = True

        ok = False
        try:
            with self.auth_lock():
                self.login()
            ok = True
        except Exception as exc:  # noqa: BLE001
            logger.error("Bambu Cloud re-login failed: %s", exc)
        finally:
            with self._reauth_condition:
                self._reauthing = False
                self._last_reauth_ok = ok
                self._last_reauth_at = time.monotonic()
                self._reauth_condition.notify_all()
        return ok

    def _connect(self, printer: Printer) -> None:
        if settings.DEMO_MODE:
            return
        serial = printer.serial
        with self._lock:
            if serial in self.clients:
                return
            if serial in self._connecting:
                self._reconnect_pending.add(serial)
                return
            self._connecting.add(serial)
            epoch = self._connect_epochs.setdefault(serial, 0)
        try:
            client = BambuClient()

            with self.auth_lock():
                session_gen = self.cloud_client._session_generation
                token = self.cloud_client.token or get_cloud_token()
                if not token or self.cloud_client._session_generation != session_gen:
                    if not token:
                        logger.info(
                            "Printer %s needs a Bambu Cloud account, but none is connected",
                            serial,
                        )
                    return
                with self._lock:
                    if self._connect_epochs.get(serial, 0) != epoch:
                        return
                self.cloud_client.token = token
            try:
                user_id = self.cloud_client.get_user_id()
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "Could not resolve the Bambu Cloud user id for %s: %s",
                    serial,
                    exc,
                )
                should_retry = self.cloud_client._session_generation == session_gen
                if should_retry:
                    with self._lock:
                        should_retry = self._connect_epochs.get(serial, 0) == epoch
                if should_retry:
                    self._schedule_reconnect(serial)
                return
            if self.cloud_client._session_generation != session_gen:
                return
            client.configure(
                settings.BAMBU_CLOUD_MQTT_HOST,
                serial,
                username=f"u_{user_id}",
                password=token,
                port=settings.BAMBU_CLOUD_MQTT_PORT,
            )

            if not client.is_configured:
                logger.info("Printer %s is not configured — MQTT skipped", serial)
                return

            with self._lock:
                if (
                    self._connect_epochs.get(serial, 0) != epoch
                    or self.cloud_client._session_generation != session_gen
                ):
                    return
            client.connect()

            canceled = False
            with self._lock:
                if (
                    self._connect_epochs.get(serial, 0) != epoch
                    or self.cloud_client._session_generation != session_gen
                ):
                    canceled = True
                elif serial not in self.clients:
                    self.clients[serial] = client
                else:
                    # Someone else registered a client while we connected.
                    canceled = True
            if canceled:
                client.disconnect()
        finally:
            retry = False
            with self._lock:
                self._connecting.discard(serial)
                if serial in self._reconnect_pending:
                    self._reconnect_pending.discard(serial)
                    # A racing reload only needs a retry if this connect did
                    # not leave a healthy client behind; otherwise the retry
                    # would tear that client down again.
                    retry = serial not in self.clients
            if retry:
                self._schedule_reconnect(serial, delay=0.5)

    def configure_and_connect(self) -> None:
        """Load all configured printers and start one MQTT client per printer."""
        if settings.DEMO_MODE:
            # The public demo reports synthetic status and never opens a real
            # Bambu Cloud MQTT connection.
            return
        with Session(engine) as session:
            printers = crud.get_printers(session=session)

        for printer in printers:
            self._connect(printer)

    def disconnect(self) -> None:
        with self._lock:
            for serial in self._connect_epochs:
                self._connect_epochs[serial] += 1
            self._reconnect_pending.clear()
            clients = list(self.clients.values())
            self.clients.clear()
            timers = list(self._reconnect_timers.values())
            self._reconnect_timers.clear()
        for timer in timers:
            timer.cancel()
        for client in clients:
            client.disconnect()

    def _schedule_reconnect(self, serial: str, delay: float = 60.0) -> None:
        """Retry a cloud connection that failed transiently."""
        with self._lock:
            if serial in self._reconnect_timers:
                return

            def run() -> None:
                with self._lock:
                    self._reconnect_timers.pop(serial, None)
                self.reload_printer(serial)

            timer = threading.Timer(delay, run)
            timer.daemon = True
            self._reconnect_timers[serial] = timer
        timer.start()

    def reload(self) -> None:
        if settings.DEMO_MODE:
            return
        self.disconnect()
        self.configure_and_connect()

    def reload_printer(self, serial: str) -> None:
        if settings.DEMO_MODE:
            return
        with self._lock:
            self._connect_epochs[serial] = self._connect_epochs.get(serial, 0) + 1
            client = self.clients.pop(serial, None)
            timer = self._reconnect_timers.pop(serial, None)
        if timer:
            timer.cancel()
        if client:
            client.disconnect()

        with Session(engine) as session:
            printer = crud.get_printer_by_serial(session=session, serial=serial)
        if printer:
            self._connect(printer)

    def get_client(self, serial: str) -> BambuClient | None:
        if settings.DEMO_MODE:
            return None
        with self._lock:
            return self.clients.get(serial)

    def get_status(self, serial: str) -> dict:
        if settings.DEMO_MODE:
            return demo_printer_status(serial)
        client = self.get_client(serial)
        if client is None:
            return {"connected": False, "status": "no_data"}
        return client.get_status()

    def get_statuses(self) -> dict[str, dict]:
        if settings.DEMO_MODE:
            return demo_printer_statuses()
        with self._lock:
            clients = list(self.clients.items())
        return {serial: client.get_status() for serial, client in clients}


printer_service = PrinterService(BambuCloudClient())
