"""media playback_path (WebKit-safe remux)

Revision ID: c5d9e47a1b38
Revises: b8d4e27c1a05
Create Date: 2026-09-18 16:00:00.000000

"""
from alembic import op
import sqlalchemy as sa


revision = 'c5d9e47a1b38'
down_revision = 'b8d4e27c1a05'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('media', sa.Column('playback_path', sa.String(length=255), nullable=True))


def downgrade() -> None:
    op.drop_column('media', 'playback_path')
