"""Database-backed account refresh sessions with rotation and replay revocation."""

from __future__ import annotations

import hashlib
import secrets
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException
from sqlalchemy import select, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from models import AccountRefreshSession

ACCOUNT_REFRESH_TTL = timedelta(days=30)
ACCOUNT_SESSION_TTL = timedelta(days=90)


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _new_token(session_id: str) -> str:
    return f"{session_id}.{secrets.token_urlsafe(48)}"


def _parse_token(token: str) -> tuple[str, str]:
    try:
        session_id, secret = token.split(".", 1)
        if str(uuid.UUID(session_id)) != session_id or len(secret) < 48:
            raise ValueError
        return session_id, secret
    except (ValueError, AttributeError):
        raise HTTPException(status_code=401, detail="Invalid or expired account session.") from None


def _unavailable(session: Session) -> HTTPException:
    session.rollback()
    return HTTPException(status_code=503, detail="Account session protection is temporarily unavailable.")


def create_account_refresh_session(session: Session, user_id: int) -> tuple[str, datetime]:
    now = datetime.now(timezone.utc)
    session_id = str(uuid.uuid4())
    absolute_expiry = now + ACCOUNT_SESSION_TTL
    expiry = min(now + ACCOUNT_REFRESH_TTL, absolute_expiry)
    token = _new_token(session_id)
    try:
        session.add(AccountRefreshSession(
            session_id=session_id,
            user_id=user_id,
            token_hash=_hash_token(token),
            expires_at=expiry,
            absolute_expires_at=absolute_expiry,
        ))
        session.commit()
        return token, absolute_expiry
    except SQLAlchemyError:
        raise _unavailable(session) from None


def rotate_account_refresh_session(session: Session, token: str) -> tuple[int, str, datetime]:
    session_id, _ = _parse_token(token)
    now = datetime.now(timezone.utc)
    try:
        # Serialize rotations for a session, including simultaneous requests.
        session.execute(
            text("SELECT pg_advisory_xact_lock(hashtextextended(:session_id, 0))"),
            {"session_id": session_id},
        )
        records = list(session.execute(
            select(AccountRefreshSession)
            .where(AccountRefreshSession.session_id == session_id)
            .with_for_update()
        ).scalars())

        if not records:
            session.rollback()
            raise HTTPException(status_code=401, detail="Invalid or expired account session.")

        matching = next((row for row in records if row.token_hash == _hash_token(token)), None)
        if matching is None:
            session.rollback()
            raise HTTPException(status_code=401, detail="Invalid or expired account session.")
        if matching.consumed_at is not None:
            # Parallel tabs can submit the same cookie before either response
            # updates the shared browser cookie jar. Treat a brief overlap as
            # a retryable race; a later replay revokes the session.
            if now - matching.consumed_at <= timedelta(seconds=30):
                session.rollback()
                raise HTTPException(status_code=409, detail="Account session refresh is already in progress.")
            for row in records:
                if row.revoked_at is None:
                    row.revoked_at = now
            session.commit()
            raise HTTPException(status_code=401, detail="Account refresh-token reuse detected.")
        if (
            matching.revoked_at is not None
            or matching.expires_at <= now
            or matching.absolute_expires_at <= now
        ):
            for row in records:
                if row.revoked_at is None:
                    row.revoked_at = now
            session.commit()
            raise HTTPException(status_code=401, detail="Account session expired.");

        replacement = _new_token(session_id)
        replacement_expiry = min(now + ACCOUNT_REFRESH_TTL, matching.absolute_expires_at)
        matching.consumed_at = now
        session.add(AccountRefreshSession(
            session_id=session_id,
            user_id=matching.user_id,
            token_hash=_hash_token(replacement),
            expires_at=replacement_expiry,
            absolute_expires_at=matching.absolute_expires_at,
        ))
        session.commit()
        return matching.user_id, replacement, matching.absolute_expires_at
    except HTTPException:
        raise
    except SQLAlchemyError:
        raise _unavailable(session) from None


def revoke_account_refresh_session(session: Session, token: str | None) -> None:
    if not token:
        return
    try:
        session_id, _ = _parse_token(token)
        now = datetime.now(timezone.utc)
        session.execute(
            text("SELECT pg_advisory_xact_lock(hashtextextended(:session_id, 0))"),
            {"session_id": session_id},
        )
        records = list(session.execute(
            select(AccountRefreshSession)
            .where(AccountRefreshSession.session_id == session_id)
            .with_for_update()
        ).scalars())
        if not any(row.token_hash == _hash_token(token) for row in records):
            session.rollback()
            return
        for row in records:
            if row.revoked_at is None:
                row.revoked_at = now
        session.commit()
    except HTTPException:
        session.rollback()
        return
    except SQLAlchemyError:
        raise _unavailable(session) from None
