"""Add backward-compatible multi-language columns (language_code, native_lang, reading_hint).

Revision ID: e7c4b10a9f32
Revises: d6b3c90f4a21
Create Date: 2026-12-19
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "e7c4b10a9f32"
down_revision: Union[str, None] = "d6b3c90f4a21"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("levels", sa.Column("language_code", sa.String(length=16), nullable=False, server_default="en"))
    op.add_column("courses", sa.Column("language_code", sa.String(length=16), nullable=False, server_default="en"))
    op.add_column("courses", sa.Column("native_lang", sa.String(length=16), nullable=False, server_default="zh"))
    op.add_column("sentences", sa.Column("reading_hint", sa.Text(), nullable=True))
    op.add_column("vocabulary", sa.Column("language_code", sa.String(length=16), nullable=False, server_default="en"))
    op.add_column("review_items", sa.Column("language_code", sa.String(length=16), nullable=False, server_default="en"))
    op.add_column("learning_statistics", sa.Column("language_code", sa.String(length=16), nullable=False, server_default="en"))


def downgrade() -> None:
    op.drop_column("learning_statistics", "language_code")
    op.drop_column("review_items", "language_code")
    op.drop_column("vocabulary", "language_code")
    op.drop_column("sentences", "reading_hint")
    op.drop_column("courses", "native_lang")
    op.drop_column("courses", "language_code")
    op.drop_column("levels", "language_code")
