"""Add persistent anonymous refresh-token sessions.

Revision ID: e2a7c9b41f60
Revises: d6e8f2a91c40
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "e2a7c9b41f60"
down_revision: Union[str, Sequence[str], None] = "d6e8f2a91c40"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "anonymous_refresh_sessions",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("session_id", sa.String(length=36), nullable=False),
        sa.Column("anonymous_id", sa.String(length=36), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("absolute_expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "token_hash",
            name="uq_anonymous_refresh_token_hash",
        ),
    )
    op.create_index(
        "ix_anonymous_refresh_session_id",
        "anonymous_refresh_sessions",
        ["session_id"],
    )
    op.create_index(
        "ix_anonymous_refresh_anonymous_id",
        "anonymous_refresh_sessions",
        ["anonymous_id"],
    )


def downgrade() -> None:
    op.drop_index(
        "ix_anonymous_refresh_anonymous_id",
        table_name="anonymous_refresh_sessions",
    )
    op.drop_index(
        "ix_anonymous_refresh_session_id",
        table_name="anonymous_refresh_sessions",
    )
    op.drop_table("anonymous_refresh_sessions")
