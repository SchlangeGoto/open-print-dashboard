import logging
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from sqlmodel import SQLModel

from app import crud
from app.api.deps import SessionDep, get_current_active_superuser, reject_in_demo_mode
from app.core.bambu_exceptions import (
    CloudflareError,
    CodeExpiredError,
    CodeIncorrectError,
    CodeRequiredError,
)
from app.core.config import settings
from app.core.demo_seed import demo_profile
from app.core.store import get_cloud_token
from app.models import Message
from app.services.printer_service import printer_service

logger = logging.getLogger("uvicorn.error")

router = APIRouter(
    prefix="/bambu",
    tags=["bambu"],
    dependencies=[Depends(get_current_active_superuser)],
)


class BambuLoginRequest(SQLModel):
    email: str
    password: str


class BambuVerifyRequest(SQLModel):
    code: str


_pending_login = False
_pending_credentials: tuple[str, str] | None = None


@router.post("/login/start", dependencies=[Depends(reject_in_demo_mode)])
def login_start(payload: BambuLoginRequest) -> Any:
    """
    Start a Bambu Lab cloud login. Some accounts require an email code before
    the login completes; in that case ``requireCode`` is returned.
    """
    global _pending_login, _pending_credentials
    with printer_service.auth_lock():
        if get_cloud_token() and printer_service.cloud_client.is_token_valid():
            raise HTTPException(status_code=400, detail="Already logged in")
        try:
            printer_service.login(email=payload.email, password=payload.password)
            _pending_login = False
            _pending_credentials = None
            return {"message": "Login successful"}
        except CodeRequiredError:
            _pending_login = True
            _pending_credentials = (payload.email, payload.password)
            return {"requireCode": True, "message": "Check your email for a code"}
        except CloudflareError:
            _pending_login = False
            _pending_credentials = None
            raise HTTPException(
                status_code=503, detail="Blocked by Cloudflare, try again later"
            )
        except Exception:
            _pending_login = False
            _pending_credentials = None
            # Never reflect upstream/Bambu error text (hosts, account ids).
            logger.exception("Bambu Cloud login failed")
            raise HTTPException(
                status_code=500, detail="Could not sign in to Bambu Cloud"
            )


@router.post("/login/verify", dependencies=[Depends(reject_in_demo_mode)])
def login_verify(payload: BambuVerifyRequest) -> Any:
    """
    Complete a Bambu Lab cloud login with the emailed verification code.
    """
    global _pending_login, _pending_credentials
    with printer_service.auth_lock():
        if not _pending_login:
            raise HTTPException(status_code=400, detail="No pending login session")

        email, password = _pending_credentials or (None, None)
        try:
            printer_service.login(payload.code, email=email, password=password)
            _pending_login = False
            _pending_credentials = None
            return {"message": "Login successful"}
        except CodeExpiredError:
            return {
                "codeExpired": True,
                "message": "Code expired — a new one has been sent to your email",
            }
        except CodeIncorrectError:
            raise HTTPException(status_code=400, detail="Incorrect code, try again")
        except Exception:
            logger.exception("Bambu Cloud verification failed")
            raise HTTPException(
                status_code=500, detail="Could not verify the Bambu Cloud code"
            )


@router.get("/profile")
def get_profile() -> Any:
    """
    Return the Bambu Lab account profile. Also validates the stored token.
    """
    if settings.DEMO_MODE:
        return demo_profile()
    return printer_service.cloud_client.get_user_profile()


@router.delete(
    "/session",
    response_model=Message,
    dependencies=[Depends(reject_in_demo_mode)],
)
def delete_session(session: SessionDep) -> Any:
    """Sign out of Bambu Cloud and forget the stored account credentials."""
    global _pending_login, _pending_credentials
    with printer_service.auth_lock():
        _pending_login = False
        _pending_credentials = None
        crud.clear_cloud_credentials(session=session)
        printer_service.disconnect()
        printer_service.cloud_client.reset_session()
    return Message(message="Bambu Lab session cleared")
