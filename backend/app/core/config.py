import logging
import os
import secrets
import tempfile
from pathlib import Path
from typing import Any

from pydantic import (
    EmailStr,
    Field,
    PostgresDsn,
    computed_field,
    field_validator,
    model_validator,
)
from pydantic_settings import BaseSettings, SettingsConfigDict

# In Docker this resolves to /app/data; in a checkout it is <repo>/data.
DEFAULT_SECRET_KEY_FILE = Path(__file__).resolve().parents[3] / "data" / "secret_key"

logger = logging.getLogger("uvicorn.error")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        # Use the top level .env file (one level above ./backend/)
        env_file="../.env",
        env_ignore_empty=True,
        extra="ignore",
    )

    API_V1_STR: str = "/api/v1"
    PROJECT_NAME: str = "OpenPrintDashboard"
    # Set by the released container. "dev" means a source checkout.
    APP_VERSION: str = "dev"
    # Host-mounted directory shared with the updater sidecar.
    UPDATER_DIR: Path = Path("/app/updater")
    UPDATE_REPO: str = "SchlangeGoto/open-print-dashboard"
    UPDATE_GITHUB_TOKEN: str | None = None
    SECRET_KEY: str
    # Where an auto-generated key is persisted when none is configured.
    SECRET_KEY_FILE: Path = DEFAULT_SECRET_KEY_FILE
    # Encrypts the stored Bambu Cloud credentials. When unset, a key is derived
    # from SECRET_KEY for backwards compatibility. Set this to rotate
    # SECRET_KEY without losing the stored Bambu login.
    BAMBU_CREDENTIALS_KEY: str | None = None
    # Short-lived access tokens are refreshed transparently by the web and
    # native clients. Refresh tokens rotate on every use and stay valid while
    # the session is active.
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60
    REFRESH_TOKEN_EXPIRE_DAYS: int = 30
    # A just-rotated token may be retried by a racing tab without treating it
    # as a stolen token. After this window, reuse revokes every session.
    REFRESH_TOKEN_REUSE_GRACE_SECONDS: int = 30
    # Short-lived QR pairing tokens for configuring the mobile app.
    PAIRING_TOKEN_EXPIRE_SECONDS: int = Field(default=180, ge=30, le=600)
    FRONTEND_HOST: str = "http://localhost:3000"

    DATABASE_URL: PostgresDsn

    @field_validator("DATABASE_URL", mode="before")
    @classmethod
    def _use_psycopg_driver(cls, value: str | PostgresDsn) -> str:
        database_url = str(value)
        for scheme in ("postgres://", "postgresql://"):
            if database_url.startswith(scheme):
                database_url = database_url.replace(scheme, "postgresql+psycopg://", 1)
                break
        # psycopg returns bytes for text columns on SQL_ASCII databases, which
        # breaks SQLAlchemy's server-version probe and string handling. Ask the
        # server for UTF8 client encoding; it is a no-op on UTF8 databases.
        if "client_encoding=" not in database_url:
            separator = "&" if "?" in database_url else "?"
            database_url = f"{database_url}{separator}client_encoding=utf8"
        return database_url

    # Optional bootstrap of the first superuser. When unset, the setup wizard
    # creates the first account instead.
    FIRST_SUPERUSER: EmailStr | None = None
    FIRST_SUPERUSER_PASSWORD: str | None = None

    # Public demo deployment. Seeds a demo account and synthetic dataset,
    # serves synthetic printer status, and disables outbound Bambu Cloud and
    # updater actions. Never enable this on a real self-hosted instance.
    DEMO_MODE: bool = False
    DEMO_USER_EMAIL: EmailStr = "demo@openprintdash.app"
    DEMO_USER_PASSWORD: str = "demo-openprintdash"

    # Used by the test suite to create a non-superuser account.
    EMAIL_TEST_USER: EmailStr = "test@example.com"

    # Email / SMTP (Mailpit in local development)
    SMTP_TLS: bool = True
    SMTP_SSL: bool = False
    SMTP_PORT: int = 587
    SMTP_HOST: str | None = None
    SMTP_USER: str | None = None
    SMTP_PASSWORD: str | None = None
    EMAILS_FROM_EMAIL: EmailStr | None = None
    EMAILS_FROM_NAME: str | None = None
    EMAIL_RESET_TOKEN_EXPIRE_HOURS: int = 1

    @model_validator(mode="after")
    def _set_default_emails_from(self) -> "Settings":
        if not self.EMAILS_FROM_NAME:
            self.EMAILS_FROM_NAME = self.PROJECT_NAME
        return self

    @model_validator(mode="before")
    @classmethod
    def _ensure_secret_key(cls, data: Any) -> Any:
        """Generate and persist a key on first start when none is configured.

        A container cannot prompt on ``docker compose up -d``, so the key is
        created once, written to the data volume and reused afterwards. A
        missing key, the placeholder from ``.env.example`` or a key shorter
        than 32 characters is replaced.
        """
        if not isinstance(data, dict):
            return data
        value = str(data.get("SECRET_KEY") or "").strip()
        if value and value.lower() != "changethis" and len(value) >= 32:
            return data

        path = Path(
            data.get("SECRET_KEY_FILE")
            or os.getenv("SECRET_KEY_FILE")
            or DEFAULT_SECRET_KEY_FILE
        )
        if path.exists():
            stored = path.read_text().strip()
            if len(stored) >= 32:
                data["SECRET_KEY"] = stored
                logger.warning("Using the SECRET_KEY persisted at %s", path)
                return data

        key = secrets.token_hex(32)
        path.parent.mkdir(parents=True, exist_ok=True)
        # Write atomically with 0600 from creation (O_CREAT | O_EXCL via mkstemp)
        # so the key is never world-readable or written through a predictable
        # temp path/symlink, and a crash mid-write cannot truncate the key.
        fd, raw_tmp_path = tempfile.mkstemp(
            dir=path.parent, prefix=f".{path.name}.", suffix=".tmp"
        )
        tmp_path = Path(raw_tmp_path)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as tmp_file:
                tmp_file.write(key + "\n")
            try:
                tmp_path.chmod(0o600)
            except OSError:
                pass
            os.replace(tmp_path, path)
        except Exception:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass
            raise
        data["SECRET_KEY"] = key
        logger.warning(
            "No usable SECRET_KEY configured; generated one at %s. Keep this "
            "file: losing it invalidates sessions and stored Bambu credentials.",
            path,
        )
        return data

    @model_validator(mode="after")
    def _reject_insecure_secret_key(self) -> "Settings":
        if len(self.SECRET_KEY) < 32:
            raise ValueError("SECRET_KEY must be at least 32 characters")
        if self.BAMBU_CREDENTIALS_KEY and len(self.BAMBU_CREDENTIALS_KEY) < 32:
            raise ValueError("BAMBU_CREDENTIALS_KEY must be at least 32 characters")
        # The demo password is a public, intentionally weak credential for the
        # shared demo deployment. Production settings reject weak credentials,
        # but demo mode deliberately allows this one. Still require it to be
        # usable by the account model, which accepts 8-128 characters.
        if self.DEMO_MODE and not (8 <= len(self.DEMO_USER_PASSWORD) <= 128):
            raise ValueError("DEMO_USER_PASSWORD must be between 8 and 128 characters")
        return self

    @computed_field  # type: ignore[prop-decorator]
    @property
    def emails_enabled(self) -> bool:
        return bool(self.SMTP_HOST and self.EMAILS_FROM_EMAIL)

    # Bambu Cloud MQTT. Global accounts use the us broker; mainland China
    # accounts use cn.mqtt.bambulab.com.
    BAMBU_CLOUD_MQTT_HOST: str = "us.mqtt.bambulab.com"
    BAMBU_CLOUD_MQTT_PORT: int = 8883

    # Deprecated: LAN mode is retired and these are no longer read. Kept for
    # one release so existing .env files keep loading, then removed.
    PRINTER_IP: str | None = None
    PRINTER_SERIAL: str | None = None
    PRINTER_ACCESS_CODE: str | None = None


settings = Settings()  # type: ignore
