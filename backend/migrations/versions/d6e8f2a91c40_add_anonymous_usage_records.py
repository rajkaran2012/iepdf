"""Add persistent anonymous daily usage records.

Revision ID: d6e8f2a91c40
Revises: f4a8c1d92e70
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "d6e8f2a91c40"
down_revision: Union[str, Sequence[str], None] = "f4a8c1d92e70"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "anonymous_usage_records",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("anonymous_id", sa.String(length=36), nullable=False),
        sa.Column("usage_date", sa.Date(), nullable=False),
        sa.Column(
            "task_count",
            sa.Integer(),
            server_default="0",
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "task_count >= 0",
            name="ck_anonymous_usage_task_count_nonnegative",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "anonymous_id",
            "usage_date",
            name="uq_anonymous_usage_identity_date",
        ),
    )


def downgrade() -> None:
    op.drop_table("anonymous_usage_records")
