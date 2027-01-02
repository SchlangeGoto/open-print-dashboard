import math
import uuid
from collections.abc import Generator
from datetime import UTC, datetime
from typing import Annotated

import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from jwt.exceptions import InvalidTokenError
from sqlmodel import Session

from app.core import security
from app.core.config import settings
from app.core.db import engine
from app.models import User


def reject_in_demo_mode() -> None:
    """Block destructive or outbound actions on the shared public demo."""
    if settings.DEMO_MODE:
        raise HTTPException(status_code=403, detail="Disabled in demo mode")


def is_demo_account(user: User) -> bool:
    """Whether ``user`` is the shared demo account in demo mode."""
    return bool(
        settings.DEMO_MODE
        and user.email.lower() == str(settings.DEMO_USER_EMAIL).lower()
    )


reusable_oauth2 = OAuth2PasswordBearer(
    tokenUrl=f"{settings.API_V1_STR}/login/access-token"
)

CREDENTIALS_ERROR = HTTPException(
    status_code=status.HTTP_401_UNAUTHORIZED,
    detail="Could not validate credentials",
    headers={"WWW-Authenticate": "Bearer"},
)


def get_db() -> Generator[Session]:
    with Session(engine) as session:
        yield session


SessionDep = Annotated[Session, Depends(get_db)]
TokenDep = Annotated[str, Depends(reusable_oauth2)]


def get_current_user(session: SessionDep, token: TokenDep) -> User:
    try:
        payload = jwt.decode(
            token, settings.SECRET_KEY, algorithms=[security.ALGORITHM]
        )
    except InvalidTokenError:
        raise CREDENTIALS_ERROR
    if not isinstance(payload, dict):
        raise CREDENTIALS_ERROR
    if "type" in payload and payload["type"] != "access":
        raise CREDENTIALS_ERROR
    sub = payload.get("sub")
    if not isinstance(sub, str):
        raise CREDENTIALS_ERROR
    iat = payload.get("iat")
    if iat is not None and (
        isinstance(iat, bool)
        or not isinstance(iat, (int, float))
        or not math.isfinite(iat)
    ):
        raise CREDENTIALS_ERROR
    try:
        user_id = uuid.UUID(sub)
    except ValueError:
        raise CREDENTIALS_ERROR
    user = session.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    if not user.is_active:
        raise HTTPException(
            status_code=401,
            detail="Inactive user",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if user.sessions_revoked_at is not None:
        if iat is None:
            raise CREDENTIALS_ERROR
        try:
            issued_at = datetime.fromtimestamp(iat, UTC)
        except (OverflowError, OSError, ValueError):
            raise CREDENTIALS_ERROR
        revoked_at = user.sessions_revoked_at
        if revoked_at.tzinfo is None:
            revoked_at = revoked_at.replace(tzinfo=UTC)
        if issued_at < revoked_at:
            raise CREDENTIALS_ERROR
    return user


CurrentUser = Annotated[User, Depends(get_current_user)]


def get_current_active_superuser(current_user: CurrentUser) -> User:
    if not current_user.is_superuser:
        raise HTTPException(
            status_code=403, detail="The user doesn't have enough privileges"
        )
    return current_user
