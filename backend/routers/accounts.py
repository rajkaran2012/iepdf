"""Account endpoints."""

import ipaddress

from typing import Generator, Literal
import re
from datetime import datetime, timezone

import logging

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from database import SessionLocal
from models import AdminPlanAudit, EmailVerificationToken, Subscription, User
from security.access_tokens import create_access_token
from security.account_refresh import (
    create_account_refresh_session,
    revoke_account_refresh_session,
    rotate_account_refresh_session,
)
from security.anonymous_access import (
    ANONYMOUS_TOKEN_TTL_SECONDS,
    create_anonymous_token,
    decode_anonymous_token,
    decode_anonymous_refresh_claims,
)
from security.anonymous_refresh import create_refresh_session, rotate_refresh_session
from security.turnstile import verify_turnstile_token
from security.anonymous_quota import reserve_anonymous_daily_task
from security.email_sender import EmailDeliveryError, send_verification_email
from security.email_verification import create_verification_token
from security.passwords import hash_password, verify_password
from security.email_verification_service import consume_verification_token
from security.account_access import AccountContext, require_account, reserve_daily_task
from security.tool_access import AnonymousContext, effective_visitor_tool_limit, require_tool_access
from security.admin_access import require_admin
from security.plan_policy import FREE_POLICY, PAID_POLICY, ToolId, get_tool_limit
from security.rate_limit import enforce_rate_limit


router = APIRouter(prefix="/accounts", tags=["accounts"])

logger = logging.getLogger(__name__)

ACCOUNT_REFRESH_COOKIE = "iepdf_account_refresh"
ACCOUNT_REFRESH_COOKIE_PATH = "/accounts"
ACCOUNT_ALLOWED_ORIGINS = {
    "https://iepdf.com",
    "https://www.iepdf.com",
    "https://iepdf-web-git-feat-pdf-word-converters-rajkaran-7531s-projects.vercel.app",
    "http://localhost:3000",
}


def _require_account_browser_origin(request: Request) -> None:
    origin = request.headers.get("origin", "")
    if origin not in ACCOUNT_ALLOWED_ORIGINS:
        raise HTTPException(status_code=403, detail="Account session request origin is not allowed.")


def _set_account_refresh_cookie(response: Response, token: str, absolute_expires_at: datetime) -> None:
    max_age = max(0, int((absolute_expires_at - datetime.now(timezone.utc)).total_seconds()))
    response.set_cookie(
        key=ACCOUNT_REFRESH_COOKIE,
        value=token,
        max_age=max_age,
        httponly=True,
        secure=True,
        samesite="lax",
        path=ACCOUNT_REFRESH_COOKIE_PATH,
    )


def _clear_account_refresh_cookie(response: Response) -> None:
    response.delete_cookie(
        key=ACCOUNT_REFRESH_COOKIE,
        httponly=True,
        secure=True,
        samesite="lax",
        path=ACCOUNT_REFRESH_COOKIE_PATH,
    )


def _anonymous_client_ip(request: Request) -> str:
    """Read the client IP supplied by the trusted Render edge."""
    value = request.headers.get("cf-connecting-ip", "").strip()
    try:
        return str(ipaddress.ip_address(value))
    except ValueError:
        raise HTTPException(
            status_code=503,
            detail="Anonymous access protection is temporarily unavailable.",
        ) from None



def get_db() -> Generator[Session, None, None]:
    """Yield a request-scoped database session."""
    session = SessionLocal()
    try:
        yield session
    finally:
        session.close()


class VerifyEmailRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    token: str = Field(min_length=1, max_length=512)


class LoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=1, max_length=128)

    from pydantic import field_validator as _field_validator

    @_field_validator("email")
    @classmethod
    def normalize_and_validate_email(cls, value: str) -> str:
        normalized = value.strip().lower()
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", normalized):
            raise ValueError("Enter a valid email address.")
        return normalized



class RegisterRequest(BaseModel):
    """Validated registration input; plaintext passwords are never persisted."""

    model_config = ConfigDict(extra="forbid")
    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=12, max_length=128)

    @classmethod
    def validate_email(cls, value: str) -> str:
        normalized = value.strip().lower()
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", normalized):
            raise ValueError("Enter a valid email address.")
        return normalized

    # Pydantic v2 field validation
    from pydantic import field_validator as _field_validator

    @_field_validator("email")
    @classmethod
    def normalize_and_validate_email(cls, value: str) -> str:
        return cls.validate_email(value)


def _registration_accepted() -> dict[str, str]:
    # Use the same response for existing and newly accepted accounts.
    return {
        "status": "accepted",
        "message": "If the account can be registered, a verification email will be sent.",
    }


@router.post("/register", status_code=202)
def register_account(
    payload: RegisterRequest,
    session: Session = Depends(get_db),
) -> dict[str, str]:
    """Create a pending account and request email verification.

    Only a token hash is stored. The account remains pending until verification.
    Repeated requests for a pending account rotate its unused verification token.
    """
    enforce_rate_limit(session, "register", payload.email)
    raw_token: str | None = None

    try:
        user = session.execute(
            select(User)
            .where(User.email == payload.email)
            .with_for_update()
        ).scalar_one_or_none()

        if user is not None and user.status != "pending":
            return _registration_accepted()

        if user is None:
            user = User(
                email=payload.email,
                password_hash=hash_password(payload.password),
                status="pending",
            )
            session.add(user)
            session.flush()
        elif not user.password_hash:
            user.password_hash = hash_password(payload.password)

        now = datetime.now(timezone.utc)

        old_tokens = session.execute(
            select(EmailVerificationToken)
            .where(
                EmailVerificationToken.user_id == user.id,
                EmailVerificationToken.used_at.is_(None),
            )
            .with_for_update()
        ).scalars().all()

        for old_token in old_tokens:
            old_token.used_at = now

        raw_token, token_hash, expires_at = create_verification_token(now)
        session.add(
            EmailVerificationToken(
                user_id=user.id,
                token_hash=token_hash,
                expires_at=expires_at,
            )
        )
        session.commit()

    except IntegrityError:
        session.rollback()
        # Handles concurrent duplicate registration without exposing account state.
        return _registration_accepted()
    except Exception:
        session.rollback()
        raise HTTPException(
            status_code=500,
            detail="Registration could not be completed.",
        ) from None

    try:
        send_verification_email(payload.email, raw_token)
    except EmailDeliveryError:
        # The account remains pending. A repeated registration request rotates
        # the token and can retry delivery without creating a duplicate account.
        raise HTTPException(
            status_code=503,
            detail="The account is pending, but the verification email could not be sent. Please retry registration.",
        ) from None

    return _registration_accepted()


@router.post("/verify-email")
def verify_email(
    payload: VerifyEmailRequest,
    session: Session = Depends(get_db),
) -> dict[str, str]:
    """Verify an email token and activate its pending account."""
    enforce_rate_limit(session, "verify-email", payload.token)
    try:
        verified = consume_verification_token(session, payload.token)
        if not verified:
            session.rollback()
            raise HTTPException(
                status_code=400,
                detail="Verification link is invalid or expired.",
            )

        session.commit()
        return {"status": "verified"}

    except HTTPException:
        raise
    except Exception:
        session.rollback()
        raise HTTPException(
            status_code=500,
            detail="Email verification could not be completed.",
        ) from None



@router.post("/login")
def login_account(
    payload: LoginRequest,
    request: Request,
    response: Response,
    session: Session = Depends(get_db),
) -> dict[str, object]:
    """Authenticate an active account and issue a short-lived access token."""
    _require_account_browser_origin(request)
    enforce_rate_limit(session, "login", payload.email)
    try:
        user = session.execute(
            select(User).where(User.email == payload.email)
        ).scalar_one_or_none()

        if (
            user is None
            or not verify_password(payload.password, user.password_hash)
            or user.status != "active"
        ):
            raise HTTPException(
                status_code=401,
                detail="Invalid credentials or account not verified.",
                headers={"WWW-Authenticate": "Bearer"},
            )

        refresh_token, absolute_expires_at = create_account_refresh_session(session, user.id)
        _set_account_refresh_cookie(response, refresh_token, absolute_expires_at)
        return {
            "access_token": create_access_token(user.id),
            "token_type": "bearer",
            "expires_in": 3600,
        }
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(
            status_code=500,
            detail="Login could not be completed.",
        ) from None


class ReserveTaskRequest(BaseModel):
    """Browser-side task reservation; the server resolves plan and limits."""
    model_config = ConfigDict(extra="forbid")
    tool_id: Literal["merge", "split", "compress", "pdf-to-jpg", "jpg-to-pdf", "pdf-to-word", "word-to-pdf"]


class AnonymousRefreshRequest(BaseModel):
    """Refresh an anonymous session using its signed refresh credential."""
    model_config = ConfigDict(extra="forbid")
    refresh_token: str = Field(min_length=1, max_length=2048)


class AnonymousIssueRequest(BaseModel):
    """Request a new anonymous identity after completing Turnstile."""
    model_config = ConfigDict(extra="forbid")
    turnstile_token: str = Field(min_length=1, max_length=4096)


def _anonymous_token_response(
    identity: str,
    refresh_token: str,
    refresh_expires_at: datetime,
) -> dict[str, object]:
    access_token, stable_identity = create_anonymous_token(identity)
    refresh_expires_in = max(
        0,
        int((refresh_expires_at - datetime.now(timezone.utc)).total_seconds()),
    )
    return {
        "access_token": access_token,
        "refresh_token": refresh_token,
        "token_type": "bearer",
        "expires_in": ANONYMOUS_TOKEN_TTL_SECONDS,
        "refresh_expires_in": refresh_expires_in,
        "plan_id": "free",
    }


@router.post("/anonymous/issue")
def issue_anonymous_access(
    payload: AnonymousIssueRequest,
    request: Request,
    session: Session = Depends(get_db),
) -> dict[str, object]:
    """Issue an anonymous identity with a persistent, bounded refresh session."""
    # Temporary staging diagnostics: record only stage names and status/class,
    # never client IPs, tokens, request bodies, or exception messages.
    try:
        client_ip = _anonymous_client_ip(request)
    except HTTPException as exc:
        logger.warning("anonymous_issue_diagnostic stage=client_ip result=failed status=%s", exc.status_code)
        raise
    logger.info("anonymous_issue_diagnostic stage=client_ip result=ok")

    try:
        enforce_rate_limit(session, "anonymous-issue", client_ip)
    except HTTPException as exc:
        logger.warning("anonymous_issue_diagnostic stage=rate_limit result=failed status=%s", exc.status_code)
        raise
    except Exception as exc:
        logger.error("anonymous_issue_diagnostic stage=rate_limit result=error exception_class=%s", type(exc).__name__)
        raise
    logger.info("anonymous_issue_diagnostic stage=rate_limit result=ok")

    try:
        verify_turnstile_token(payload.turnstile_token)
    except HTTPException as exc:
        logger.warning("anonymous_issue_diagnostic stage=turnstile result=failed status=%s", exc.status_code)
        raise
    except Exception as exc:
        logger.error("anonymous_issue_diagnostic stage=turnstile result=error exception_class=%s", type(exc).__name__)
        raise
    logger.info("anonymous_issue_diagnostic stage=turnstile result=ok")

    try:
        _, identity = create_anonymous_token()
    except HTTPException as exc:
        logger.warning("anonymous_issue_diagnostic stage=anonymous_token result=failed status=%s", exc.status_code)
        raise
    except Exception as exc:
        logger.error("anonymous_issue_diagnostic stage=anonymous_token result=error exception_class=%s", type(exc).__name__)
        raise
    logger.info("anonymous_issue_diagnostic stage=anonymous_token result=ok")

    try:
        refresh_token = create_refresh_session(session, identity)
        refresh_claims = decode_anonymous_refresh_claims(refresh_token)
    except HTTPException as exc:
        logger.warning("anonymous_issue_diagnostic stage=refresh_session result=failed status=%s", exc.status_code)
        raise
    except Exception as exc:
        logger.error("anonymous_issue_diagnostic stage=refresh_session result=error exception_class=%s", type(exc).__name__)
        raise
    logger.info("anonymous_issue_diagnostic stage=refresh_session result=ok")
    return _anonymous_token_response(
        identity,
        refresh_token,
        refresh_claims["expires_at"],
    )


@router.post("/anonymous/refresh")
def refresh_anonymous_access(
    payload: AnonymousRefreshRequest,
    request: Request,
    session: Session = Depends(get_db),
) -> dict[str, object]:
    """Rotate a single-use refresh credential and preserve its original identity."""
    enforce_rate_limit(
        session,
        "anonymous-issue",
        _anonymous_client_ip(request),
    )
    claims = decode_anonymous_refresh_claims(payload.refresh_token)
    refresh_token = rotate_refresh_session(session, claims)
    replacement_claims = decode_anonymous_refresh_claims(refresh_token)
    return _anonymous_token_response(
        claims["anonymous_id"],
        refresh_token,
        replacement_claims["expires_at"],
    )


@router.post("/reserve-task")
def reserve_browser_task(
    payload: ReserveTaskRequest,
    account: AccountContext = Depends(require_account),
) -> dict[str, str]:
    """Reserve one daily task for a browser-processed tool."""
    reserve_daily_task(account, payload.tool_id)
    return {"status": "reserved", "tool_id": payload.tool_id}


@router.post("/anonymous/reserve-task")
def reserve_anonymous_browser_task(
    payload: ReserveTaskRequest,
    visitor: AnonymousContext = Depends(require_tool_access),
) -> dict[str, str]:
    """Reserve one daily task for an anonymous browser visitor."""
    if not isinstance(visitor, AnonymousContext):
        raise HTTPException(status_code=403, detail="This endpoint is reserved for anonymous visitors.")
    reserve_anonymous_daily_task(visitor.session, visitor.anonymous_id)
    return {"status": "reserved", "tool_id": payload.tool_id}


@router.get("/anonymous/me")
def get_anonymous_plan(
    visitor: AnonymousContext = Depends(require_tool_access),
) -> dict[str, object]:
    """Return the server-resolved anonymous Free plan and tool limits."""
    if not isinstance(visitor, AnonymousContext):
        raise HTTPException(status_code=403, detail="This endpoint is reserved for anonymous visitors.")

    tools: dict[str, dict[str, int]] = {}
    for tool_id in ("merge", "split", "compress", "pdf-to-jpg", "jpg-to-pdf", "pdf-to-word", "word-to-pdf"):
        limit = effective_visitor_tool_limit(visitor, tool_id)
        tools[tool_id] = {
            "min_files": limit.min_files,
            "max_files": limit.max_files,
            "max_file_size_bytes": limit.max_file_size_bytes,
            "max_total_size_bytes": limit.max_total_size_bytes,
        }

    return {
        "plan_id": "free",
        "daily_task_limit": FREE_POLICY.daily_task_limit,
        "show_ads": FREE_POLICY.show_ads,
        "watermark_enabled": FREE_POLICY.watermark_enabled,
        "priority_eligible": FREE_POLICY.priority_eligible,
        "tools": tools,
    }
class PlanAssignmentRequest(BaseModel):
    """Manual plan assignment restricted to configured administrators."""
    model_config = ConfigDict(extra="forbid")
    user_id: int = Field(gt=0)
    plan_id: Literal["free", "paid"]


@router.post("/admin/set-plan")
def admin_set_plan(
    payload: PlanAssignmentRequest,
    account: AccountContext = Depends(require_admin),
) -> dict[str, object]:
    """Assign a plan to an active account using one database transaction."""
    session = account.session

    try:
        target = session.execute(
            select(User)
            .where(User.id == payload.user_id)
            .with_for_update()
        ).scalar_one_or_none()

        if target is None or target.status != "active":
            raise HTTPException(
                status_code=404,
                detail="Active target account not found.",
            )

        subscriptions = session.execute(
            select(Subscription)
            .where(
                Subscription.user_id == target.id,
                Subscription.status == "active",
            )
            .with_for_update()
        ).scalars().all()

        now = datetime.now(timezone.utc)

        # Match account_access.py: only a currently effective Paid
        # subscription makes the previous effective plan Paid.
        previous_plan = "free"
        for subscription in subscriptions:
            if subscription.plan_id != "paid":
                continue
            starts = subscription.starts_at
            ends = subscription.ends_at
            if starts is not None and starts.tzinfo is None:
                starts = starts.replace(tzinfo=timezone.utc)
            if ends is not None and ends.tzinfo is None:
                ends = ends.replace(tzinfo=timezone.utc)
            if (starts is None or starts <= now) and (
                ends is None or ends > now
            ):
                previous_plan = "paid"
                break

        for subscription in subscriptions:
            subscription.status = "cancelled"

        session.add(
            Subscription(
                user_id=target.id,
                plan_id=payload.plan_id,
                status="active",
                starts_at=now,
            )
        )
        session.add(
            AdminPlanAudit(
                admin_user_id=account.user.id,
                target_user_id=target.id,
                previous_plan=previous_plan,
                assigned_plan=payload.plan_id,
            )
        )
        # Force pending inserts/constraints to be checked before commit.
        # Both records and subscription status changes share this transaction.
        session.flush()
        session.commit()

        logger.info(
            "Manual plan assignment completed: admin_user_id=%s target_user_id=%s plan_id=%s",
            account.user.id,
            target.id,
            payload.plan_id,
        )
        return {
            "status": "updated",
            "user_id": target.id,
            "plan_id": payload.plan_id,
        }

    except HTTPException:
        session.rollback()
        raise
    except Exception:
        session.rollback()
        raise HTTPException(
            status_code=500,
            detail="Plan assignment could not be completed.",
        ) from None


@router.get("/me")
def get_current_account(
    account: AccountContext = Depends(require_account),
) -> dict[str, object]:
    """Return the authenticated account's effective server-resolved plan."""
    policy = PAID_POLICY if account.plan_id == "paid" else FREE_POLICY
    tools: dict[str, dict[str, int]] = {}

    for tool_id in (
        "merge",
        "split",
        "compress",
        "pdf-to-jpg",
        "jpg-to-pdf",
        "pdf-to-word",
        "word-to-pdf",
    ):
        limit = get_tool_limit(
            policy,
            tool_id,  # type: ignore[arg-type]
            special_merge_authorized=(
                account.special_merge_authorized and tool_id == "merge"
            ),
        )
        tools[tool_id] = {
            "min_files": limit.min_files,
            "max_files": limit.max_files,
            "max_file_size_bytes": limit.max_file_size_bytes,
            "max_total_size_bytes": limit.max_total_size_bytes,
        }

    return {
        "user_id": account.user.id,
        "plan_id": account.plan_id,
        "daily_task_limit": policy.daily_task_limit,
        "show_ads": policy.show_ads,
        "watermark_enabled": policy.watermark_enabled,
        "priority_eligible": policy.priority_eligible,
        "tools": tools,
    }

@router.post("/refresh")
def refresh_account_session(
    request: Request,
    response: Response,
    session: Session = Depends(get_db),
) -> dict[str, object]:
    """Rotate the HttpOnly refresh cookie and issue a new short-lived access token."""
    _require_account_browser_origin(request)
    refresh_token = request.cookies.get(ACCOUNT_REFRESH_COOKIE)
    if not refresh_token:
        _clear_account_refresh_cookie(response)
        response.status_code = 401
        return {"detail": "Account session is missing or expired."}

    try:
        user_id, replacement, absolute_expires_at = rotate_account_refresh_session(
            session, refresh_token
        )
    except HTTPException as exc:
        if exc.status_code == 401:
            _clear_account_refresh_cookie(response)
            response.status_code = 401
            return {"detail": exc.detail}
        raise

    # Persist the rotated credential before further account checks so a
    # transient database or signing failure cannot strand the browser with a
    # refresh token that has already been consumed.
    _set_account_refresh_cookie(response, replacement, absolute_expires_at)
    try:
        user = session.execute(
            select(User).where(User.id == user_id)
        ).scalar_one_or_none()
    except Exception:
        response.status_code = 503
        return {"detail": "Account session could not be verified. Please retry."}

    if user is None or user.status != "active":
        revoke_account_refresh_session(session, replacement)
        _clear_account_refresh_cookie(response)
        response.status_code = 401
        return {"detail": "Account is no longer active."}

    try:
        access_token = create_access_token(user.id)
    except Exception:
        response.status_code = 503
        return {"detail": "Account authentication is temporarily unavailable."}

    return {
        "access_token": access_token,
        "token_type": "bearer",
        "expires_in": 3600,
    }


@router.post("/logout")
def logout_account_session(
    request: Request,
    response: Response,
    session: Session = Depends(get_db),
) -> dict[str, str]:
    """Revoke the current refresh session and clear its browser cookie."""
    _require_account_browser_origin(request)
    try:
        revoke_account_refresh_session(
            session,
            request.cookies.get(ACCOUNT_REFRESH_COOKIE),
        )
    except HTTPException as exc:
        _clear_account_refresh_cookie(response)
        response.status_code = exc.status_code
        return {"detail": str(exc.detail)}
    _clear_account_refresh_cookie(response)
    return {"status": "signed_out"}

