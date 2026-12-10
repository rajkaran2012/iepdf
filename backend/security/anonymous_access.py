"""Separate HMAC-signed tokens for anonymous iePDF visitors."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import time
import uuid
from datetime import datetime, timezone

from fastapi import HTTPException

ANONYMOUS_TOKEN_TTL_SECONDS = 24 * 60 * 60
_TOKEN_TYPE = "IEPDF-ANONYMOUS"
_CLOCK_SKEW_SECONDS = 60


def _secret() -> bytes:
    value = os.environ.get("ANONYMOUS_TOKEN_SECRET", "")
    secret = value.encode("utf-8")
    if len(secret) < 32:
        raise HTTPException(
            status_code=503,
            detail="Anonymous access is not configured.",
        )
    return secret


def _b64encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64decode(value: str) -> bytes:
    if not re.fullmatch(r"[A-Za-z0-9_-]+", value):
        raise ValueError("Invalid base64 segment.")
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def create_anonymous_token(
    anonymous_id: str | None = None,
    *,
    now: int | None = None,
) -> tuple[str, str]:
    """Create a signed token, preserving an existing validated identity."""
    issued = int(time.time()) if now is None else int(now)

    try:
        identity = str(uuid.UUID(anonymous_id)) if anonymous_id else str(uuid.uuid4())
    except (ValueError, TypeError, AttributeError):
        raise HTTPException(
            status_code=401,
            detail="Invalid anonymous identity.",
        ) from None

    header = _b64encode(
        json.dumps(
            {"alg": "HS256", "typ": _TOKEN_TYPE},
            separators=(",", ":"),
        ).encode("utf-8")
    )
    payload = _b64encode(
        json.dumps(
            {
                "sub": identity,
                "typ": _TOKEN_TYPE,
                "iat": issued,
                "exp": issued + ANONYMOUS_TOKEN_TTL_SECONDS,
                "jti": secrets.token_urlsafe(16),
            },
            separators=(",", ":"),
        ).encode("utf-8")
    )

    unsigned = f"{header}.{payload}"
    signature = hmac.new(
        _secret(),
        unsigned.encode("ascii"),
        hashlib.sha256,
    ).digest()

    return f"{unsigned}.{_b64encode(signature)}", identity


def decode_anonymous_token(
    token: str,
    *,
    now: int | None = None,
) -> str:
    """Validate an anonymous token and return its stable UUID identity."""
    try:
        header, payload, signature = token.split(".")
        unsigned = f"{header}.{payload}"

        expected = hmac.new(
            _secret(),
            unsigned.encode("ascii"),
            hashlib.sha256,
        ).digest()

        if not hmac.compare_digest(expected, _b64decode(signature)):
            raise ValueError("Invalid signature.")

        header_data = json.loads(_b64decode(header))
        data = json.loads(_b64decode(payload))

        if header_data != {"alg": "HS256", "typ": _TOKEN_TYPE}:
            raise ValueError("Invalid token header.")

        if data.get("typ") != _TOKEN_TYPE:
            raise ValueError("Invalid token type.")

        identity = str(uuid.UUID(data["sub"]))
        if identity != data["sub"]:
            raise ValueError("Non-canonical identity.")

        issued = data["iat"]
        expires = data["exp"]
        token_id = data["jti"]

        if (
            isinstance(issued, bool)
            or not isinstance(issued, int)
            or isinstance(expires, bool)
            or not isinstance(expires, int)
            or not isinstance(token_id, str)
            or len(token_id) < 16
        ):
            raise ValueError("Invalid token claims.")

        current = int(time.time()) if now is None else int(now)

        if (
            issued > current + _CLOCK_SKEW_SECONDS
            or expires <= current
            or expires <= issued
            or expires - issued != ANONYMOUS_TOKEN_TTL_SECONDS
        ):
            raise ValueError("Invalid token lifetime.")

        return identity

    except HTTPException:
        raise
    except Exception:
        raise HTTPException(
            status_code=401,
            detail="Invalid or expired anonymous token.",
        ) from None



ANONYMOUS_REFRESH_TOKEN_TTL_SECONDS = 365 * 24 * 60 * 60
_REFRESH_TOKEN_TYPE = "IEPDF-ANONYMOUS-REFRESH"


def create_anonymous_refresh_token(
    anonymous_id: str,
    *,
    session_id: str | None = None,
    absolute_expires_at: datetime | None = None,
    now: int | None = None,
) -> str:
    """Create a separately signed refresh token for a validated identity."""
    issued = int(time.time()) if now is None else int(now)
    maximum_expiry = issued + ANONYMOUS_REFRESH_TOKEN_TTL_SECONDS
    if absolute_expires_at is not None:
        if absolute_expires_at.tzinfo is None:
            raise HTTPException(status_code=400, detail="Invalid session expiry.")
        maximum_expiry = min(maximum_expiry, int(absolute_expires_at.timestamp()))
    if maximum_expiry <= issued:
        raise HTTPException(status_code=401, detail="Anonymous session has expired.")


    try:
        identity = str(uuid.UUID(anonymous_id))
        if identity != anonymous_id:
            raise ValueError("Non-canonical identity.")
    except (ValueError, TypeError, AttributeError):
        raise HTTPException(
            status_code=401,
            detail="Invalid anonymous identity.",
        ) from None

    try:
        stable_session_id = str(uuid.UUID(session_id)) if session_id else str(uuid.uuid4())
        if session_id is not None and stable_session_id != session_id:
            raise ValueError("Non-canonical session ID.")
    except (ValueError, TypeError, AttributeError):
        raise HTTPException(
            status_code=401,
            detail="Invalid anonymous session.",
        ) from None

    header = _b64encode(
        json.dumps(
            {"alg": "HS256", "typ": _REFRESH_TOKEN_TYPE},
            separators=(",", ":"),
        ).encode("utf-8")
    )
    payload = _b64encode(
        json.dumps(
            {
                "sub": identity,
                "sid": stable_session_id,
                "typ": _REFRESH_TOKEN_TYPE,
                "iat": issued,
                "exp": maximum_expiry,
                "jti": secrets.token_urlsafe(32),
            },
            separators=(",", ":"),
        ).encode("utf-8")
    )

    unsigned = f"{header}.{payload}"
    signature = hmac.new(
        _secret(),
        unsigned.encode("ascii"),
        hashlib.sha256,
    ).digest()

    return f"{unsigned}.{_b64encode(signature)}"


def decode_anonymous_refresh_claims(
    token: str,
    *,
    now: int | None = None,
) -> dict[str, object]:
    """Validate a refresh token and return its stable UUID identity."""
    try:
        header, payload, signature = token.split(".")
        unsigned = f"{header}.{payload}"

        expected = hmac.new(
            _secret(),
            unsigned.encode("ascii"),
            hashlib.sha256,
        ).digest()

        if not hmac.compare_digest(expected, _b64decode(signature)):
            raise ValueError("Invalid signature.")

        header_data = json.loads(_b64decode(header))
        data = json.loads(_b64decode(payload))

        if header_data != {"alg": "HS256", "typ": _REFRESH_TOKEN_TYPE}:
            raise ValueError("Invalid refresh-token header.")

        if data.get("typ") != _REFRESH_TOKEN_TYPE:
            raise ValueError("Invalid refresh-token type.")

        identity = str(uuid.UUID(data["sub"]))
        if identity != data["sub"]:
            raise ValueError("Non-canonical identity.")

        session_id = str(uuid.UUID(data["sid"]))
        if session_id != data["sid"]:
            raise ValueError("Non-canonical session ID.")

        issued = data["iat"]
        expires = data["exp"]
        token_id = data["jti"]

        if (
            isinstance(issued, bool)
            or not isinstance(issued, int)
            or isinstance(expires, bool)
            or not isinstance(expires, int)
            or not isinstance(token_id, str)
            or len(token_id) < 32
        ):
            raise ValueError("Invalid refresh-token claims.")

        current = int(time.time()) if now is None else int(now)

        if (
            issued > current + _CLOCK_SKEW_SECONDS
            or expires <= current
            or expires <= issued
            or expires - issued > ANONYMOUS_REFRESH_TOKEN_TTL_SECONDS
        ):
            raise ValueError("Invalid refresh-token lifetime.")

        return {
            "anonymous_id": identity,
            "session_id": session_id,
            "token_id": token_id,
            "expires_at": datetime.fromtimestamp(expires, tz=timezone.utc),
        }

    except HTTPException:
        raise
    except Exception:
        raise HTTPException(
            status_code=401,
            detail="Invalid or expired anonymous refresh token.",
        ) from None



def decode_anonymous_refresh_token(
    token: str,
    *,
    now: int | None = None,
) -> str:
    """Validate a refresh token and return its stable anonymous identity."""
    claims = decode_anonymous_refresh_claims(token, now=now)
    return str(claims["anonymous_id"])
