"""Persistent daily quota enforcement for anonymous iePDF visitors."""

from __future__ import annotations

from datetime import datetime, timezone

from fastapi import HTTPException
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from models import AnonymousUsageRecord
from security.plan_policy import FREE_POLICY


def reserve_anonymous_daily_task(
    session: Session,
    anonymous_id: str,
) -> None:
    """Atomically reserve one daily Free-plan task for an anonymous visitor."""
    daily_limit = FREE_POLICY.daily_task_limit

    if not isinstance(daily_limit, int) or daily_limit <= 0:
        raise HTTPException(
            status_code=503,
            detail="Anonymous usage limits are not configured.",
        )

    if not anonymous_id:
        raise HTTPException(
            status_code=401,
            detail="A valid anonymous identity is required.",
        )

    now = datetime.now(timezone.utc)

    statement = pg_insert(AnonymousUsageRecord).values(
        anonymous_id=anonymous_id,
        usage_date=now.date(),
        task_count=1,
        updated_at=now,
    )

    statement = statement.on_conflict_do_update(
        index_elements=[
            AnonymousUsageRecord.anonymous_id,
            AnonymousUsageRecord.usage_date,
        ],
        set_={
            "task_count": AnonymousUsageRecord.task_count + 1,
            "updated_at": now,
        },
        where=AnonymousUsageRecord.task_count < daily_limit,
    ).returning(AnonymousUsageRecord.task_count)

    try:
        reserved = session.execute(statement).scalar_one_or_none()

        if reserved is None:
            session.rollback()
            raise HTTPException(
                status_code=429,
                detail=(
                    f"Daily free-plan limit of {daily_limit} tasks reached. "
                    "Try again tomorrow or sign in to upgrade your plan."
                ),
            )

        session.commit()

    except HTTPException:
        raise
    except Exception:
        session.rollback()
        raise HTTPException(
            status_code=503,
            detail="Usage limits could not be verified. Please try again.",
        ) from None
