import uuid
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException
from sqlalchemy.exc import IntegrityError
from sqlmodel import select

from app.api.deps import CurrentUser, SessionDep
from app.core.config import settings
from app.models import (
    Message,
    PushToken,
    PushTokenCreate,
    PushTokenPublic,
)

router = APIRouter(prefix="/push", tags=["push"])


@router.post("/register", response_model=PushTokenPublic)
def register_push_token(
    *, session: SessionDep, current_user: CurrentUser, payload: PushTokenCreate
) -> Any:
    platform = payload.platform.strip().lower()[:20] or "unknown"
    if platform not in ("ios", "android", "unknown"):
        raise HTTPException(status_code=422, detail="Unsupported platform")
    token = payload.token.strip()
    if not token:
        raise HTTPException(status_code=422, detail="Push token is required")
    if settings.DEMO_MODE:
        # Never store real visitor device tokens in the shared demo database.
        return PushTokenPublic(
            id=uuid.uuid4(),
            platform=platform,
            created_at=datetime.now(UTC),
        )
    existing = session.exec(select(PushToken).where(PushToken.token == token)).first()
    if existing:
        existing.user_id = current_user.id
        existing.platform = platform
        session.add(existing)
        session.commit()
        session.refresh(existing)
        return existing
    row = PushToken(user_id=current_user.id, token=token, platform=platform)
    session.add(row)
    try:
        session.commit()
    except IntegrityError:
        # A concurrent register won the unique index. Rebind that row.
        session.rollback()
        existing = session.exec(select(PushToken).where(PushToken.token == token)).one()
        existing.user_id = current_user.id
        existing.platform = platform
        session.add(existing)
        session.commit()
        session.refresh(existing)
        return existing
    session.refresh(row)
    return row


@router.post("/unregister", response_model=Message)
def unregister_push_token(
    *, session: SessionDep, current_user: CurrentUser, payload: PushTokenCreate
) -> Any:
    if settings.DEMO_MODE:
        return Message(message="Push token removed")
    row = session.exec(
        select(PushToken)
        .where(PushToken.token == payload.token)
        .where(PushToken.user_id == current_user.id)
    ).first()
    if row:
        session.delete(row)
        session.commit()
    return Message(message="Push token removed")
