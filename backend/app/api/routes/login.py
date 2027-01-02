import threading
import time
import uuid
from collections import OrderedDict
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, status
from fastapi.responses import HTMLResponse
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy import delete, or_
from sqlmodel import Session, col, select

from app import crud
from app.api.deps import (
    CurrentUser,
    SessionDep,
    get_current_active_superuser,
    is_demo_account,
    reject_in_demo_mode,
)
from app.core import security
from app.core.config import settings
from app.models import (
    Message,
    NewPassword,
    RefreshToken,
    RefreshTokenRequest,
    Token,
    User,
    UserPublic,
    UserUpdate,
)
from app.utils import (
    generate_password_reset_token,
    generate_reset_password_email,
    send_email,
    verify_password_reset_token,
)

router = APIRouter(tags=["login"])

REFRESH_TOKEN_RETENTION_DAYS = 30
PASSWORD_RECOVERY_IP_RATE_LIMIT = 10
PASSWORD_RECOVERY_EMAIL_RATE_LIMIT = 5
PASSWORD_RECOVERY_RATE_WINDOW_SECONDS = 300.0
PASSWORD_RECOVERY_MAX_RATE_LIMIT_KEYS = 4096

_recovery_rate_lock = threading.Lock()
_recovery_ip_attempts: OrderedDict[str, list[float]] = OrderedDict()
_recovery_email_attempts: OrderedDict[str, list[float]] = OrderedDict()


def reset_password_recovery_rate_limit() -> None:
    """Clear in-memory password-recovery throttling state, for tests."""
    with _recovery_rate_lock:
        _recovery_ip_attempts.clear()
        _recovery_email_attempts.clear()


def _prune_attempts(
    buckets: OrderedDict[str, list[float]], key: str, cutoff: float
) -> list[float] | None:
    attempts = buckets.get(key)
    if attempts is None:
        return None
    fresh = [stamp for stamp in attempts if stamp > cutoff]
    if not fresh:
        del buckets[key]
        return None
    buckets[key] = fresh
    buckets.move_to_end(key)
    return fresh


def _record_attempt(
    buckets: OrderedDict[str, list[float]], key: str, now: float
) -> None:
    attempts = buckets.get(key)
    if attempts is None:
        if len(buckets) >= PASSWORD_RECOVERY_MAX_RATE_LIMIT_KEYS:
            buckets.popitem(last=False)
        buckets[key] = [now]
    else:
        attempts.append(now)
        buckets.move_to_end(key)


def _allow_password_recovery_attempt(ip_key: str, email_key: str, now: float) -> bool:
    cutoff = now - PASSWORD_RECOVERY_RATE_WINDOW_SECONDS
    with _recovery_rate_lock:
        ip_attempts = _prune_attempts(_recovery_ip_attempts, ip_key, cutoff)
        email_attempts = _prune_attempts(_recovery_email_attempts, email_key, cutoff)
        if (
            ip_attempts is not None
            and len(ip_attempts) >= PASSWORD_RECOVERY_IP_RATE_LIMIT
        ) or (
            email_attempts is not None
            and len(email_attempts) >= PASSWORD_RECOVERY_EMAIL_RATE_LIMIT
        ):
            return False
        _record_attempt(_recovery_ip_attempts, ip_key, now)
        _record_attempt(_recovery_email_attempts, email_key, now)
        return True


def _client_ip(request: Request) -> str:
    if request.client is None or not request.client.host:
        return "unknown"
    return request.client.host[:64]


def _as_utc(value: datetime) -> datetime:
    """Normalize database datetimes, which may come back without a timezone."""
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _refresh_error(detail: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=detail,
        headers={"WWW-Authenticate": "Bearer"},
    )


def _revoke_all_refresh_tokens(
    session: Session, user_id: uuid.UUID, *, user: User | None = None
) -> None:
    """Revoke every session and pending pairing token for the user."""
    crud.revoke_user_refresh_tokens(session=session, user_id=user_id, user=user)


def _purge_stale_refresh_tokens(session: Session, user_id: uuid.UUID) -> None:
    now = datetime.now(UTC)
    cutoff = now - timedelta(days=REFRESH_TOKEN_RETENTION_DAYS)
    session.execute(
        delete(RefreshToken)
        .where(
            col(RefreshToken.user_id) == user_id,
            or_(
                col(RefreshToken.expires_at) < now,
                col(RefreshToken.revoked_at) < cutoff,
            ),
        )
        .execution_options(synchronize_session=False)
    )


def issue_token_pair(session: Session, user: User) -> Token:
    """Create an access token plus a fresh, rotating refresh token."""
    _purge_stale_refresh_tokens(session, user.id)
    raw_refresh_token = security.generate_refresh_token()
    session.add(
        RefreshToken(
            user_id=user.id,
            token_hash=security.hash_refresh_token(raw_refresh_token),
            expires_at=datetime.now(UTC)
            + timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS),
        )
    )
    session.commit()
    return Token(
        access_token=security.create_access_token(
            user.id,
            expires_delta=timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES),
        ),
        refresh_token=raw_refresh_token,
        expires_in=settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60,
    )


@router.post("/login/access-token")
def login_access_token(
    session: SessionDep, form_data: Annotated[OAuth2PasswordRequestForm, Depends()]
) -> Token:
    """
    OAuth2 compatible token login, get an access token for future requests.
    """
    user = crud.authenticate(
        session=session, email=form_data.username, password=form_data.password
    )
    if not user:
        raise HTTPException(status_code=400, detail="Incorrect email or password")
    # Serialize with deactivation, which locks the user before revoking
    # tokens. Without this, a login could insert a new token after the
    # revocation statement and survive account deactivation.
    user = session.exec(
        select(User)
        .where(User.id == user.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).one()
    if not user.is_active:
        raise HTTPException(status_code=400, detail="Inactive user")
    return issue_token_pair(session, user)


@router.post("/login/refresh")
def refresh_access_token(session: SessionDep, body: RefreshTokenRequest) -> Token:
    """Rotate a refresh token and issue a new access token.

    Refresh tokens are single-use. Reusing an already rotated token outside a
    short retry window revokes every session for that user, which limits the
    damage from a stolen token.
    """
    token_hash = security.hash_refresh_token(body.refresh_token)
    found = session.exec(
        select(RefreshToken).where(RefreshToken.token_hash == token_hash)
    ).first()
    now = datetime.now(UTC)
    if not found:
        raise _refresh_error("Invalid refresh token")

    # Lock the user before the token, matching update_user's lock order. A
    # refresh and a deactivation that touch the same rows must not deadlock,
    # and no new token may be inserted after deactivation revoked them.
    user = session.exec(
        select(User)
        .where(User.id == found.user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).first()
    stored = session.exec(
        select(RefreshToken)
        .where(RefreshToken.id == found.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).first()
    if not user or not stored:
        raise _refresh_error("Invalid refresh token")

    # Check revocation before expiry: a rotated token that has also expired is
    # still evidence of reuse and must trigger the same response.
    if stored.revoked_at is not None:
        if is_demo_account(user):
            # Demo visitors share one account; never let one visitor's stale
            # token revoke every other active demo session.
            raise _refresh_error("Refresh token already rotated")
        revoked_at = _as_utc(stored.revoked_at)
        grace = timedelta(seconds=settings.REFRESH_TOKEN_REUSE_GRACE_SECONDS)
        if now - revoked_at <= grace:
            # A racing tab or a retried request. Reject the old token but do
            # not punish the other active sessions.
            raise _refresh_error("Refresh token already rotated")
        _revoke_all_refresh_tokens(session, stored.user_id, user=user)
        session.commit()
        raise _refresh_error("Refresh token reuse detected")

    if _as_utc(stored.expires_at) <= now:
        session.delete(stored)
        session.commit()
        raise _refresh_error("Refresh token expired")

    if not user.is_active:
        stored.revoked_at = now
        session.add(stored)
        session.commit()
        raise _refresh_error("Inactive user")

    stored.revoked_at = now
    session.add(stored)
    return issue_token_pair(session, user)


@router.post("/login/logout")
def logout(session: SessionDep, body: RefreshTokenRequest) -> Message:
    """Revoke a refresh token. Invalid tokens are accepted idempotently."""
    token_hash = security.hash_refresh_token(body.refresh_token)
    stored = session.exec(
        select(RefreshToken).where(RefreshToken.token_hash == token_hash)
    ).first()
    if stored and stored.revoked_at is None:
        stored.revoked_at = datetime.now(UTC)
        session.add(stored)
        session.commit()
    return Message(message="Logged out")


@router.post("/login/test-token", response_model=UserPublic)
def test_token(current_user: CurrentUser) -> Any:
    """
    Test access token.
    """
    return current_user


@router.post(
    "/password-recovery/{email}",
    dependencies=[Depends(reject_in_demo_mode)],
)
def recover_password(
    email: str,
    session: SessionDep,
    request: Request,
    background_tasks: BackgroundTasks,
) -> Message:
    """
    Password Recovery.
    """
    ip_key = _client_ip(request)
    email_key = email.strip().lower()[:255]
    if not _allow_password_recovery_attempt(ip_key, email_key, time.monotonic()):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many password recovery attempts. Try again later.",
            headers={"Retry-After": str(int(PASSWORD_RECOVERY_RATE_WINDOW_SECONDS))},
        )
    # Lock the user row so concurrent deactivation cannot be overwritten with a
    # fresh password_reset_jti.
    user = session.exec(
        select(User)
        .where(User.email == email)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).first()

    # Always return the same response to prevent email enumeration attacks.
    # Only send an email if the user actually exists, is active, and email is
    # configured. Send in a background task to avoid an SMTP timing oracle.
    if user and user.is_active and settings.emails_enabled:
        jti = uuid.uuid4().hex
        user_email = user.email
        user.password_reset_jti = jti
        session.add(user)
        session.commit()
        password_reset_token = generate_password_reset_token(email=user_email, jti=jti)
        email_data = generate_reset_password_email(
            email_to=user_email, email=user_email, token=password_reset_token
        )
        background_tasks.add_task(
            send_email,
            email_to=user_email,
            subject=email_data.subject,
            html_content=email_data.html_content,
        )
    return Message(
        message="If that email is registered, we sent a password recovery link"
    )


@router.post("/reset-password/")
def reset_password(session: SessionDep, body: NewPassword) -> Message:
    """
    Reset password.
    """
    payload = verify_password_reset_token(token=body.token)
    if not payload:
        raise HTTPException(status_code=400, detail="Invalid token")
    # Lock the user row before checking active status and jti so concurrent
    # resets with the same single-use link cannot both succeed.
    user = session.exec(
        select(User)
        .where(User.email == payload["email"])
        .with_for_update()
        .execution_options(populate_existing=True)
    ).first()
    if not user:
        # Don't reveal that the user doesn't exist - use the same error as an
        # invalid token.
        raise HTTPException(status_code=400, detail="Invalid token")
    if is_demo_account(user):
        raise HTTPException(status_code=403, detail="Disabled in demo mode")
    if not user.is_active:
        raise HTTPException(status_code=400, detail="Inactive user")
    if user.password_reset_jti is None or user.password_reset_jti != payload["jti"]:
        # Already used, superseded by a newer link, or issued before the
        # account was recreated with this email.
        raise HTTPException(status_code=400, detail="Invalid token")
    # Burn the link in the same transaction as the password change.
    # The user row is already locked above with FOR UPDATE.
    user.password_reset_jti = None
    session.add(user)
    crud.update_user(
        session=session,
        db_user=user,
        user_in=UserUpdate(password=body.new_password),
        lock_user=False,
    )
    return Message(message="Password updated successfully")


@router.post(
    "/password-recovery-html-content/{email}",
    dependencies=[
        Depends(get_current_active_superuser),
        Depends(reject_in_demo_mode),
    ],
    response_class=HTMLResponse,
)
def recover_password_html_content(email: str, session: SessionDep) -> Any:
    """
    HTML Content for Password Recovery (useful for previewing emails).
    """
    user = crud.get_user_by_email(session=session, email=email)
    if not user:
        raise HTTPException(
            status_code=404,
            detail="The user with this email does not exist in the system.",
        )
    jti = uuid.uuid4().hex
    user.password_reset_jti = jti
    session.add(user)
    session.commit()
    password_reset_token = generate_password_reset_token(email=email, jti=jti)
    email_data = generate_reset_password_email(
        email_to=user.email, email=email, token=password_reset_token
    )
    return HTMLResponse(
        content=email_data.html_content, headers={"subject": email_data.subject}
    )
