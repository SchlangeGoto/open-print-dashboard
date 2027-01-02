import uuid
from typing import Any

from sqlalchemy import case, delete, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlmodel import Session, col, func, select

from app.core.security import (
    decrypt_secret,
    encrypt_secret,
    get_password_hash,
    verify_password,
)
from app.models import (
    AppSetting,
    Filament,
    FilamentStats,
    PairingAuditLog,
    PairingToken,
    Printer,
    PrinterCreate,
    PrinterTraySpool,
    PrinterUpdate,
    PrintJobFilamentUsage,
    PushToken,
    RefreshToken,
    Spool,
    SpoolPublic,
    User,
    UserCreate,
    UserUpdate,
    get_datetime_utc,
)


# ────────────────────────────────────────────────────────────
# Users
# ────────────────────────────────────────────────────────────
def create_user(*, session: Session, user_create: UserCreate) -> User:
    db_obj = User.model_validate(
        user_create, update={"hashed_password": get_password_hash(user_create.password)}
    )
    session.add(db_obj)
    session.commit()
    session.refresh(db_obj)
    return db_obj


def update_user(
    *,
    session: Session,
    db_user: User,
    user_in: UserUpdate,
    lock_user: bool = True,
) -> Any:
    if lock_user:
        # Lock the user before touching tokens, matching the refresh path.
        db_user = session.exec(
            select(User)
            .where(User.id == db_user.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        ).one()
    user_data = user_in.model_dump(exclude_unset=True)
    password_changed = "password" in user_data
    deactivated = user_data.get("is_active") is False and db_user.is_active
    extra_data = {}
    if password_changed:
        password = user_data["password"]
        hashed_password = get_password_hash(password)
        extra_data["hashed_password"] = hashed_password
    db_user.sqlmodel_update(user_data, update=extra_data)
    session.add(db_user)
    if password_changed or deactivated:
        # A password change must invalidate every existing session, including
        # when an admin resets another user's password. Deactivation must also
        # revoke now: otherwise re-activating the account resurrects every
        # refresh token that was issued before it was disabled.
        # Do it in the same transaction so a failure cannot leave the password
        # changed with live refresh tokens.
        revoke_user_refresh_tokens(session=session, user_id=db_user.id, user=db_user)
        if deactivated:
            # Do not keep sending print titles to a disabled account.
            session.execute(
                delete(PushToken).where(col(PushToken.user_id) == db_user.id)
            )
    session.commit()
    session.refresh(db_user)
    return db_user


def get_user_by_email(*, session: Session, email: str) -> User | None:
    statement = select(User).where(User.email == email)
    session_user = session.exec(statement).first()
    return session_user


# Dummy hash to use for timing attack prevention when user is not found
# This is an Argon2 hash of a random password, used to ensure constant-time comparison
DUMMY_HASH = "$argon2id$v=19$m=65536,t=3,p=4$MjQyZWE1MzBjYjJlZTI0Yw$YTU4NGM5ZTZmYjE2NzZlZjY0ZWY3ZGRkY2U2OWFjNjk"


def authenticate(*, session: Session, email: str, password: str) -> User | None:
    db_user = get_user_by_email(session=session, email=email)
    if not db_user:
        # Prevent timing attacks by running password verification even when user doesn't exist
        verify_password(password, DUMMY_HASH)
        return None
    verified, updated_password_hash = verify_password(password, db_user.hashed_password)
    if not verified:
        return None
    if updated_password_hash:
        db_user.hashed_password = updated_password_hash
        session.add(db_user)
        session.commit()
        session.refresh(db_user)
    return db_user


def count_users(*, session: Session) -> int:
    return session.exec(select(func.count()).select_from(User)).one()


def revoke_user_refresh_tokens(
    *, session: Session, user_id: uuid.UUID, user: User | None = None
) -> None:
    """Revoke every active refresh token for a user."""
    now = get_datetime_utc()
    if user is None:
        user = session.get(User, user_id)
    elif user.id != user_id:
        raise ValueError("user.id must match user_id")
    if user:
        # Access tokens issued before this instant stop working too.
        user.sessions_revoked_at = now
        # Invalidate any outstanding password-reset link alongside sessions.
        user.password_reset_jti = None
        session.add(user)
        # Flush the user update while its row is locked, before enumerating
        # tokens. Do not rely on autoflush for the lock order.
        session.flush()
    session.execute(
        update(RefreshToken)
        .where(
            col(RefreshToken.user_id) == user_id,
            col(RefreshToken.revoked_at).is_(None),
        )
        .values(revoked_at=now)
    )
    pairing_tokens = session.exec(
        select(PairingToken).where(
            PairingToken.user_id == user_id,
            col(PairingToken.revoked_at).is_(None),
            col(PairingToken.consumed_at).is_(None),
            col(PairingToken.expires_at) > now,
        )
    ).all()
    for pairing_token in pairing_tokens:
        pairing_token.revoked_at = now
        session.add(pairing_token)
        session.add(
            PairingAuditLog(
                event="pairing.revoke",
                actor_user_id=user_id,
                token_id=pairing_token.id,
                reason="sessions_revoked",
            )
        )
    # The caller commits; revocation and the password change must be one
    # transaction.


# ────────────────────────────────────────────────────────────
# Application settings (key/value store)
# ────────────────────────────────────────────────────────────
def get_setting(*, session: Session, key: str) -> AppSetting | None:
    return session.get(AppSetting, key)


def get_setting_value(*, session: Session, key: str) -> str | None:
    setting = session.get(AppSetting, key)
    return setting.value if setting else None


def _upsert_setting(*, session: Session, key: str, value: str) -> None:
    session.execute(
        pg_insert(AppSetting)
        .values(key=key, value=value)
        .on_conflict_do_update(index_elements=["key"], set_={"value": value})
    )


def set_setting(*, session: Session, key: str, value: str) -> AppSetting:
    _upsert_setting(session=session, key=key, value=value)
    session.commit()
    setting = session.get(AppSetting, key)
    if setting is None:
        raise RuntimeError(f"Setting {key} was not persisted")
    return setting


# ────────────────────────────────────────────────────────────
# Printers
# ────────────────────────────────────────────────────────────
def get_printers(*, session: Session) -> list[Printer]:
    return list(session.exec(select(Printer).order_by(col(Printer.created_at))).all())


def get_printer(*, session: Session, printer_id: uuid.UUID) -> Printer | None:
    return session.get(Printer, printer_id)


def get_printer_by_serial(*, session: Session, serial: str) -> Printer | None:
    return session.exec(select(Printer).where(Printer.serial == serial)).first()


def count_printers(*, session: Session) -> int:
    return session.exec(select(func.count()).select_from(Printer)).one()


def create_printer(*, session: Session, printer_in: PrinterCreate) -> Printer:
    printer = Printer.model_validate(printer_in)
    session.add(printer)
    session.commit()
    session.refresh(printer)
    return printer


def update_printer(
    *, session: Session, printer: Printer, printer_in: PrinterUpdate
) -> Printer:
    printer.sqlmodel_update(printer_in.model_dump(exclude_unset=True))
    printer.updated_at = get_datetime_utc()
    session.add(printer)
    session.commit()
    session.refresh(printer)
    return printer


def delete_printer(*, session: Session, printer: Printer) -> None:
    # Unload the printer's spools in the same transaction. The FK would set
    # printer_id to null, but the spool would stay active and unreachable.
    spools = session.exec(select(Spool).where(Spool.printer_id == printer.id)).all()
    session.execute(
        delete(PrinterTraySpool).where(col(PrinterTraySpool.printer_id) == printer.id)
    )
    if spools:
        session.execute(
            delete(PrinterTraySpool).where(
                col(PrinterTraySpool.spool_id).in_([spool.id for spool in spools])
            )
        )
    for spool in spools:
        spool.printer_id = None
        spool.active = False
        session.add(spool)
    session.delete(printer)
    session.commit()


def spool_public(*, session: Session, spool: Spool) -> SpoolPublic:
    row = session.exec(
        select(PrinterTraySpool).where(PrinterTraySpool.spool_id == spool.id)
    ).first()
    return SpoolPublic.model_validate(
        spool,
        update={
            "ams_id": row.ams_id if row else None,
            "tray_id": row.tray_id if row else None,
        },
    )


def spools_public(*, session: Session, spools: list[Spool]) -> list[SpoolPublic]:
    """Serialize spools with their tray coordinates in one extra query."""
    if not spools:
        return []
    rows = session.exec(
        select(PrinterTraySpool).where(
            col(PrinterTraySpool.spool_id).in_([spool.id for spool in spools])
        )
    ).all()
    by_spool = {row.spool_id: row for row in rows}
    result: list[SpoolPublic] = []
    for spool in spools:
        row = by_spool.get(spool.id)
        result.append(
            SpoolPublic.model_validate(
                spool,
                update={
                    "ams_id": row.ams_id if row else None,
                    "tray_id": row.tray_id if row else None,
                },
            )
        )
    return result


# ────────────────────────────────────────────────────────────
# Bambu Lab cloud credentials
# ────────────────────────────────────────────────────────────
CLOUD_SETTING_KEYS = (
    "bambu_cloud_email",
    "bambu_cloud_password",
    "bambu_cloud_token",
)


def get_cloud_token(*, session: Session) -> str | None:
    value = get_setting_value(session=session, key="bambu_cloud_token")
    if not value:
        return None
    return decrypt_secret(value)


def save_cloud_token(*, session: Session, token: str) -> None:
    set_setting(session=session, key="bambu_cloud_token", value=encrypt_secret(token))


def get_cloud_credentials(*, session: Session) -> dict[str, str | None]:
    email = get_setting_value(session=session, key="bambu_cloud_email")
    password = get_setting_value(session=session, key="bambu_cloud_password")
    if not email or not password:
        return {"email": None, "password": None}
    decrypted_email = decrypt_secret(email)
    decrypted_password = decrypt_secret(password)
    if not decrypted_email or not decrypted_password:
        return {"email": None, "password": None}
    return {"email": decrypted_email, "password": decrypted_password}


def save_cloud_credentials(*, session: Session, email: str, password: str) -> None:
    # One transaction: never store an email without its password.
    _upsert_setting(
        session=session, key="bambu_cloud_email", value=encrypt_secret(email)
    )
    _upsert_setting(
        session=session, key="bambu_cloud_password", value=encrypt_secret(password)
    )
    session.commit()


def clear_cloud_credentials(*, session: Session) -> None:
    """Forget the Bambu Cloud session and the stored account credentials."""
    for key in CLOUD_SETTING_KEYS:
        setting = session.get(AppSetting, key)
        if setting:
            session.delete(setting)
    session.commit()


# ────────────────────────────────────────────────────────────
# Filament statistics
# ────────────────────────────────────────────────────────────
def get_filament_stats(*, session: Session, filament_id: uuid.UUID) -> FilamentStats:
    # An unknown weight is not stock: counting the placeholder capacity would
    # report filament that may not exist.
    spool_row = session.exec(
        select(
            func.coalesce(
                func.sum(
                    case(
                        (col(Spool.remaining_unknown).is_(False), Spool.remaining_g),
                        else_=0.0,
                    )
                ),
                0.0,
            ),
            func.coalesce(
                func.sum(
                    case(
                        (
                            col(Spool.remaining_unknown).is_(False),
                            Spool.total_weight_g,
                        ),
                        else_=0.0,
                    )
                ),
                0.0,
            ),
            func.count(),
        ).where(Spool.filament_id == filament_id)
    ).one()
    remaining_g = float(spool_row[0] or 0)
    total_g = float(spool_row[1] or 0)
    spool_count = int(spool_row[2] or 0)
    # Per-filament usage rows are indexed by filament, so stats no longer
    # scan and parse every print job. A job whose AMS mapping never resolved
    # has no row here on purpose: its stock was never reduced either, and the
    # print history still shows it.
    usage_row = session.exec(
        select(
            func.count(),
            func.coalesce(func.sum(PrintJobFilamentUsage.weight_g), 0.0),
            func.coalesce(func.sum(PrintJobFilamentUsage.cost), 0.0),
        ).where(PrintJobFilamentUsage.filament_id == filament_id)
    ).one()
    print_count = int(usage_row[0] or 0)
    total_used_g = float(usage_row[1] or 0)
    total_cost = float(usage_row[2] or 0)
    recent_prices = session.exec(
        select(Spool.price_per_kg)
        .where(Spool.filament_id == filament_id)
        .where(col(Spool.price_per_kg) > 0)
        .order_by(col(Spool.created_at).desc())
        .limit(5)
    ).all()
    prices = [price for price in recent_prices if price is not None and price > 0]
    avg_price = sum(prices) / len(prices) if prices else None

    return FilamentStats(
        remaining_g=remaining_g,
        total_g=total_g,
        used_percent=(
            max(0.0, round((1 - remaining_g / total_g) * 100, 1)) if total_g > 0 else 0
        ),
        spool_count=spool_count,
        print_count=print_count,
        total_used_g=total_used_g,
        total_cost=round(total_cost, 2),
        avg_price_per_kg=round(avg_price, 2) if avg_price else None,
    )


def get_filament_by_bambu_idx(
    *, session: Session, bambu_info_idx: str
) -> Filament | None:
    return session.exec(
        select(Filament).where(Filament.bambu_info_idx == bambu_info_idx)
    ).first()
