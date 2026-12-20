import threading
import time
import uuid
from collections import OrderedDict
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, HTTPException, Request, status
from sqlalchemy import delete, exists, or_
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlmodel import Session, col, func, select

from app.api.deps import CurrentUser, SessionDep
from app.api.routes.login import issue_token_pair
from app.core import security
from app.core.config import settings
from app.models import (
    Message,
    PairingAuditLog,
    PairingAuditLogPublic,
    PairingAuditLogsPublic,
    PairingRedeemRequest,
    PairingToken,
    PairingTokenCreateResponse,
    PairingTokenPublic,
    PairingTokensPublic,
    Token,
    User,
)

router = APIRouter(prefix="/pairing", tags=["pairing"])

REDEEM_RATE_LIMIT = 10
REDEEM_RATE_WINDOW_SECONDS = 60.0
MAX_RATE_LIMIT_KEYS = 4096
PAIRING_TOKEN_RETENTION_DAYS = 30


class _RedeemBucket:
    __slots__ = ("attempts", "logged_throttled")

    def __init__(self) -> None:
        self.attempts: list[float] = []
        self.logged_throttled = False


_rate_lock = threading.Lock()
_redeem_attempts: OrderedDict[str, _RedeemBucket] = OrderedDict()


def reset_pairing_rate_limit() -> None:
    """Clear in-memory redeem throttling state, for tests."""
    with _rate_lock:
        _redeem_attempts.clear()


def _allow_redeem_attempt(client_key: str, now: float) -> tuple[bool, bool]:
    """Return ``(allowed, should_audit_rate_limit)``.

    The audit flag is only true on the transition into the throttled state so
    unauthenticated floods cannot cause a database write per blocked request.
    """
    cutoff = now - REDEEM_RATE_WINDOW_SECONDS
    with _rate_lock:
        bucket = _redeem_attempts.get(client_key)
        if bucket is not None:
            bucket.attempts = [stamp for stamp in bucket.attempts if stamp > cutoff]
            if not bucket.attempts:
                del _redeem_attempts[client_key]
                bucket = None
            else:
                _redeem_attempts.move_to_end(client_key)
        if bucket is None:
            if len(_redeem_attempts) >= MAX_RATE_LIMIT_KEYS:
                _redeem_attempts.popitem(last=False)
            bucket = _RedeemBucket()
            _redeem_attempts[client_key] = bucket

        if len(bucket.attempts) >= REDEEM_RATE_LIMIT:
            should_audit = not bucket.logged_throttled
            bucket.logged_throttled = True
            return False, should_audit

        bucket.attempts.append(now)
        bucket.logged_throttled = False
        return True, False


def _client_ip(request: Request) -> str | None:
    if request.client is None:
        return None
    host = request.client.host
    return host[:64] if host else None


def _user_agent(request: Request) -> str | None:
    value = request.headers.get("user-agent")
    if not value:
        return None
    return value[:255]


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _audit(
    session: Session,
    *,
    event: str,
    actor_user_id: uuid.UUID | None = None,
    token_id: uuid.UUID | None = None,
    reason: str | None = None,
    request: Request | None = None,
) -> None:
    session.add(
        PairingAuditLog(
            event=event,
            actor_user_id=actor_user_id,
            token_id=token_id,
            reason=reason,
            ip_address=_client_ip(request) if request is not None else None,
            user_agent=_user_agent(request) if request is not None else None,
        )
    )


def _insert_expire_audit(
    session: Session,
    *,
    token_id: uuid.UUID,
    actor_user_id: uuid.UUID | None,
    request: Request | None = None,
) -> None:
    """Log pairing.expire once for a token, even under concurrent checks."""
    session.execute(
        pg_insert(PairingAuditLog)
        .values(
            id=uuid.uuid4(),
            event="pairing.expire",
            actor_user_id=actor_user_id,
            token_id=token_id,
            reason="expired",
            ip_address=_client_ip(request) if request is not None else None,
            user_agent=_user_agent(request) if request is not None else None,
            created_at=datetime.now(UTC),
        )
        .on_conflict_do_nothing()
    )


def _record_lazy_expiries(session: Session, user_id: uuid.UUID) -> None:
    now = datetime.now(UTC)
    has_expire_audit = exists(
        select(PairingAuditLog.id).where(
            PairingAuditLog.event == "pairing.expire",
            PairingAuditLog.token_id == PairingToken.id,
        )
    )
    rows = session.exec(
        select(PairingToken.id, PairingToken.user_id).where(
            PairingToken.user_id == user_id,
            col(PairingToken.expires_at) <= now,
            col(PairingToken.consumed_at).is_(None),
            col(PairingToken.revoked_at).is_(None),
            ~has_expire_audit,
        )
    ).all()
    if not rows:
        return
    session.execute(
        pg_insert(PairingAuditLog)
        .values(
            [
                {
                    "id": uuid.uuid4(),
                    "event": "pairing.expire",
                    "actor_user_id": token_user_id,
                    "token_id": token_id,
                    "reason": "expired",
                    "ip_address": None,
                    "user_agent": None,
                    "created_at": now,
                }
                for token_id, token_user_id in rows
            ]
        )
        .on_conflict_do_nothing()
    )
    session.commit()


def _purge_stale_pairing_tokens(
    session: Session, user_id: uuid.UUID, now: datetime
) -> None:
    cutoff = now - timedelta(days=PAIRING_TOKEN_RETENTION_DAYS)
    session.execute(
        delete(PairingToken).where(
            col(PairingToken.user_id) == user_id,
            col(PairingToken.created_at) < cutoff,
            or_(
                col(PairingToken.consumed_at).is_not(None),
                col(PairingToken.revoked_at).is_not(None),
                col(PairingToken.expires_at) < now,
            ),
        )
    )


def _status_for(token: PairingToken, now: datetime) -> str:
    if token.revoked_at is not None:
        return "revoked"
    if token.consumed_at is not None:
        return "consumed"
    if _as_utc(token.expires_at) <= now:
        return "expired"
    return "active"


def _public_token(token: PairingToken, now: datetime) -> PairingTokenPublic:
    return PairingTokenPublic(
        id=token.id,
        status=_status_for(token, now),
        created_at=token.created_at,
        expires_at=token.expires_at,
        consumed_at=token.consumed_at,
        revoked_at=token.revoked_at,
    )


@router.post("/tokens", response_model=PairingTokenCreateResponse)
def create_pairing_token(
    *, session: SessionDep, current_user: CurrentUser, request: Request
) -> Any:
    """Generate a short-lived one-time QR pairing token for the mobile app."""
    now = datetime.now(UTC)
    _record_lazy_expiries(session, current_user.id)
    _purge_stale_pairing_tokens(session, current_user.id, now)
    raw_token = security.generate_pairing_token()
    expires_at = now + timedelta(seconds=settings.PAIRING_TOKEN_EXPIRE_SECONDS)
    token = PairingToken(
        user_id=current_user.id,
        token_hash=security.hash_pairing_token(raw_token),
        created_at=now,
        expires_at=expires_at,
        created_by_ip=_client_ip(request),
        created_by_user_agent=_user_agent(request),
    )
    session.add(token)
    session.flush()
    _audit(
        session,
        event="pairing.create",
        actor_user_id=current_user.id,
        token_id=token.id,
        request=request,
    )
    session.commit()
    session.refresh(token)
    return PairingTokenCreateResponse(
        id=token.id,
        token=raw_token,
        created_at=token.created_at,
        expires_at=token.expires_at,
        expires_in=settings.PAIRING_TOKEN_EXPIRE_SECONDS,
    )


@router.get("/tokens", response_model=PairingTokensPublic)
def read_pairing_tokens(*, session: SessionDep, current_user: CurrentUser) -> Any:
    """List recent pairing tokens for the signed-in user without exposing them."""
    _record_lazy_expiries(session, current_user.id)
    now = datetime.now(UTC)
    tokens = session.exec(
        select(PairingToken)
        .where(PairingToken.user_id == current_user.id)
        .order_by(col(PairingToken.created_at).desc())
        .limit(20)
    ).all()
    count = session.exec(
        select(func.count())
        .select_from(PairingToken)
        .where(PairingToken.user_id == current_user.id)
    ).one()
    return PairingTokensPublic(
        data=[_public_token(token, now) for token in tokens],
        count=count,
    )


@router.delete("/tokens/{token_id}", response_model=Message)
def revoke_pairing_token(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    token_id: uuid.UUID,
    request: Request,
) -> Any:
    """Revoke an unused pairing token before it expires."""
    token = session.get(PairingToken, token_id)
    if token is None:
        raise HTTPException(status_code=404, detail="Pairing token not found")
    if token.user_id != current_user.id and not current_user.is_superuser:
        raise HTTPException(
            status_code=403, detail="The user doesn't have enough privileges"
        )
    now = datetime.now(UTC)
    # Lock the user before the token, matching redeem_pairing_token and
    # login/refresh, so revocation cannot race a session-wide revoke.
    session.exec(select(User).where(User.id == token.user_id).with_for_update()).first()
    locked = session.exec(
        select(PairingToken)
        .where(PairingToken.id == token_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).first()
    if locked is None:
        raise HTTPException(status_code=404, detail="Pairing token not found")
    if (
        locked.revoked_at is None
        and locked.consumed_at is None
        and _as_utc(locked.expires_at) > now
    ):
        locked.revoked_at = now
        session.add(locked)
        _audit(
            session,
            event="pairing.revoke",
            actor_user_id=current_user.id,
            token_id=locked.id,
            reason="revoked_by_user",
            request=request,
        )
        session.commit()
    return Message(message="Pairing token revoked")


@router.get("/audit", response_model=PairingAuditLogsPublic)
def read_pairing_audit_log(*, session: SessionDep, current_user: CurrentUser) -> Any:
    """Return recent pairing lifecycle events for the user."""
    statement = select(PairingAuditLog)
    if not current_user.is_superuser:
        statement = statement.where(PairingAuditLog.actor_user_id == current_user.id)
    rows = session.exec(
        statement.order_by(col(PairingAuditLog.created_at).desc()).limit(50)
    ).all()
    return PairingAuditLogsPublic(
        data=[
            PairingAuditLogPublic(
                id=row.id,
                event=row.event,
                token_id=row.token_id,
                reason=row.reason,
                ip_address=row.ip_address,
                created_at=row.created_at,
            )
            for row in rows
        ],
        count=len(rows),
    )


@router.post("/redeem", response_model=Token)
def redeem_pairing_token(
    *, session: SessionDep, body: PairingRedeemRequest, request: Request
) -> Any:
    """Exchange a one-time pairing token for a normal rotating session."""
    client_ip = _client_ip(request)
    client_key = client_ip or "unknown"
    allowed, should_audit_rate_limit = _allow_redeem_attempt(
        client_key, time.monotonic()
    )
    if not allowed:
        if should_audit_rate_limit:
            _audit(
                session,
                event="pairing.fail",
                reason="rate_limited",
                request=request,
            )
            session.commit()
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many pairing attempts. Try again later.",
        )
    now = datetime.now(UTC)

    raw_token = body.token.strip()
    if not raw_token:
        _audit(session, event="pairing.fail", reason="invalid", request=request)
        session.commit()
        raise HTTPException(status_code=400, detail="Invalid or expired pairing token")

    token_hash = security.hash_pairing_token(raw_token)
    found = session.exec(
        select(PairingToken).where(PairingToken.token_hash == token_hash)
    ).first()
    if found is None:
        _audit(session, event="pairing.fail", reason="invalid", request=request)
        session.commit()
        raise HTTPException(status_code=400, detail="Invalid or expired pairing token")

    token_id = found.id
    user_id = found.user_id

    # Lock the user before the token, matching login/refresh and deactivation.
    user = session.exec(
        select(User).where(User.id == user_id).with_for_update()
    ).first()
    token_row = session.exec(
        select(PairingToken)
        .where(PairingToken.id == token_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).first()
    if token_row is None:
        _audit(
            session,
            event="pairing.fail",
            actor_user_id=user.id if user is not None else None,
            token_id=token_id,
            reason="invalid",
            request=request,
        )
        session.commit()
        raise HTTPException(status_code=400, detail="Invalid or expired pairing token")

    if not user or not user.is_active:
        _audit(
            session,
            event="pairing.fail",
            actor_user_id=user.id if user is not None else None,
            token_id=token_id,
            reason="inactive_user",
            request=request,
        )
        session.commit()
        raise HTTPException(status_code=400, detail="Invalid or expired pairing token")

    if token_row.revoked_at is not None:
        _audit(
            session,
            event="pairing.fail",
            actor_user_id=user.id,
            token_id=token_id,
            reason="revoked",
            request=request,
        )
        session.commit()
        raise HTTPException(status_code=400, detail="Invalid or expired pairing token")

    if token_row.consumed_at is not None:
        _audit(
            session,
            event="pairing.fail",
            actor_user_id=user.id,
            token_id=token_id,
            reason="consumed",
            request=request,
        )
        session.commit()
        raise HTTPException(status_code=400, detail="Invalid or expired pairing token")

    if _as_utc(token_row.expires_at) <= now:
        _insert_expire_audit(
            session,
            token_id=token_id,
            actor_user_id=user.id,
            request=request,
        )
        _audit(
            session,
            event="pairing.fail",
            actor_user_id=user.id,
            token_id=token_id,
            reason="expired",
            request=request,
        )
        session.commit()
        raise HTTPException(status_code=400, detail="Invalid or expired pairing token")

    token_row.consumed_at = now
    session.add(token_row)
    _audit(
        session,
        event="pairing.redeem",
        actor_user_id=user.id,
        token_id=token_id,
        request=request,
    )
    return issue_token_pair(session, user)
