"""Database-backed anonymous refresh-token rotation and replay protection."""

from __future__ import annotations

import hashlib
import uuid
from datetime import datetime, timezone

from fastapi import HTTPException
from sqlalchemy import select, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from models import AnonymousRefreshSession
from security.anonymous_access import (
    create_anonymous_refresh_token,
    decode_anonymous_refresh_claims,
)


def _token_hash(token_id: str) -> str:
    """Hash a refresh token ID before storing it."""
    return hashlib.sha256(token_id.encode("utf-8")).hexdigest()


def _database_unavailable(session: Session) -> HTTPException:
    session.rollback()
    return HTTPException(
        status_code=503,
        detail="Anonymous session protection is temporarily unavailable.",
    )


def create_refresh_session(session: Session, anonymous_id: str) -> str:
    """Create a persistent refresh session and its first credential."""
    session_id = str(uuid.uuid4())
    token = create_anonymous_refresh_token(
        anonymous_id,
        session_id=session_id,
    )
    claims = decode_anonymous_refresh_claims(token)

    try:
        session.add(
            AnonymousRefreshSession(
                session_id=str(claims["session_id"]),
                anonymous_id=str(claims["anonymous_id"]),
                token_hash=_token_hash(str(claims["token_id"])),
                expires_at=claims["expires_at"],
                absolute_expires_at=claims["expires_at"],
            )
        )
        session.commit()
        return token
    except SQLAlchemyError:
        raise _database_unavailable(session) from None


def rotate_refresh_session(
    session: Session,
    claims: dict[str, object],
) -> str:
    """Consume one refresh token and atomically issue its replacement."""
    anonymous_id = str(claims["anonymous_id"])
    session_id = str(claims["session_id"])
    old_hash = _token_hash(str(claims["token_id"]))
    now = datetime.now(timezone.utc)

    try:
        # Serialize all refresh operations for this session, including
        # requests arriving before a replacement token has been inserted.
        session.execute(
            text(
                "SELECT pg_advisory_xact_lock(hashtextextended(:session_id, 0))"
            ),
            {"session_id": session_id},
        )

        records = list(
            session.execute(
                select(AnonymousRefreshSession)
                .where(AnonymousRefreshSession.session_id == session_id)
                .with_for_update()
            ).scalars()
        )

        if not records:
            session.rollback()
            raise HTTPException(
                status_code=401,
                detail="Anonymous refresh session is invalid or expired.",
            )

        matching = next(
            (
                record for record in records
                if record.token_hash == old_hash
                and record.anonymous_id == anonymous_id
            ),
            None,
        )

        if (
            matching is None
            or matching.consumed_at is not None
            or matching.revoked_at is not None
            or matching.expires_at <= now
        ):
            for record in records:
                if record.revoked_at is None:
                    record.revoked_at = now
            session.commit()
            raise HTTPException(
                status_code=401,
                detail="Anonymous refresh token reuse detected or session expired.",
            )

        replacement = create_anonymous_refresh_token(
            anonymous_id,
            session_id=session_id,
            absolute_expires_at=matching.absolute_expires_at,
        )
        replacement_claims = decode_anonymous_refresh_claims(replacement)

        matching.consumed_at = now
        session.add(
            AnonymousRefreshSession(
                session_id=session_id,
                anonymous_id=anonymous_id,
                token_hash=_token_hash(str(replacement_claims["token_id"])),
                expires_at=replacement_claims["expires_at"],
                absolute_expires_at=matching.absolute_expires_at,
            )
        )
        session.commit()
        return replacement

    except HTTPException:
        raise
    except SQLAlchemyError:
        raise _database_unavailable(session) from None
    except Exception:
        session.rollback()
        raise
