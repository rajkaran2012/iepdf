"""Add persistent refresh sessions for verified accounts.

Revision ID: 9f31a2c4d5e6
Revises: e2a7c9b41f60
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "9f31a2c4d5e6"
down_revision: Union[str, Sequence[str], None] = "e2a7c9b41f60"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "account_refresh_sessions",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("session_id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("absolute_expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("token_hash", name="uq_account_refresh_token_hash"),
    )
    op.create_index("ix_account_refresh_session_id", "account_refresh_sessions", ["session_id"])
    op.create_index("ix_account_refresh_user_id", "account_refresh_sessions", ["user_id"])


def downgrade() -> None:
    op.drop_index("ix_account_refresh_user_id", table_name="account_refresh_sessions")
    op.drop_index("ix_account_refresh_session_id", table_name="account_refresh_sessions")
    op.drop_table("account_refresh_sessions")
