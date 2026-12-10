"""Shared access enforcement for authenticated and anonymous iePDF visitors."""

from __future__ import annotations

import base64
import json
from dataclasses import dataclass
from typing import Sequence

from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials

from config import MAX_FILE_SIZE
from security.account_access import (
    AccountContext,
    bearer_scheme,
    effective_tool_limit,
    enforce_tool_access,
    get_db,
    require_account,
)
from security.anonymous_access import decode_anonymous_token
from security.anonymous_quota import reserve_anonymous_daily_task
from security.plan_policy import FREE_POLICY, ToolId, ToolLimit, get_tool_limit
from security.upload_validation import validate_upload_batch


@dataclass(frozen=True)
class AnonymousContext:
    anonymous_id: str
    session: object


VisitorContext = AccountContext | AnonymousContext


def _token_type(token: str) -> str:
    """Read the untrusted JWT header type; signature validation follows."""
    try:
        encoded_header = token.split(".", 1)[0]
        padded = encoded_header + "=" * (-len(encoded_header) % 4)
        header = json.loads(
            base64.urlsafe_b64decode(padded.encode("ascii"))
        )
        token_type = header.get("typ")
        if not isinstance(token_type, str):
            raise ValueError
        return token_type
    except (ValueError, TypeError, UnicodeError, json.JSONDecodeError):
        raise HTTPException(
            status_code=401,
            detail="A valid iePDF access token is required.",
        ) from None


def require_tool_access(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    session=Depends(get_db),
) -> VisitorContext:
    """Authenticate either an account or an anonymous visitor."""
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(
            status_code=401,
            detail="An iePDF access token is required.",
        )

    token = credentials.credentials
    token_type = _token_type(token)

    if token_type == "JWT":
        return require_account(credentials, session)

    if token_type == "IEPDF-ANONYMOUS":
        anonymous_id = decode_anonymous_token(token)
        return AnonymousContext(
            anonymous_id=anonymous_id,
            session=session,
        )

    raise HTTPException(
        status_code=401,
        detail="A valid iePDF access token is required.",
    )


def effective_visitor_tool_limit(
    context: VisitorContext,
    tool_id: ToolId,
) -> ToolLimit:
    """Resolve existing account limits or standard anonymous Free limits."""
    if isinstance(context, AccountContext):
        return effective_tool_limit(context, tool_id)

    configured = get_tool_limit(FREE_POLICY, tool_id)
    max_file_size_bytes = min(
        configured.max_file_size_bytes,
        MAX_FILE_SIZE,
    )
    return ToolLimit(
        min_files=configured.min_files,
        max_files=configured.max_files,
        max_file_size_bytes=max_file_size_bytes,
        max_total_size_bytes=max(
            configured.max_total_size_bytes,
            max_file_size_bytes,
        ),
    )


async def enforce_tool_access_for_visitor(
    context: VisitorContext,
    tool_id: ToolId,
    files: Sequence,
) -> None:
    """Validate uploads and reserve exactly one task for the visitor."""
    if isinstance(context, AccountContext):
        await enforce_tool_access(context, tool_id, files)
        return

    limits = effective_visitor_tool_limit(context, tool_id)
    await validate_upload_batch(files, limits)
    reserve_anonymous_daily_task(
        context.session,
        context.anonymous_id,
    )
