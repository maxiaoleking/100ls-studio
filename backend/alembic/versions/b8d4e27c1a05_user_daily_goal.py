"""user daily_goal_minutes

Revision ID: b8d4e27c1a05
Revises: a7c3f19b2d04
Create Date: 2026-09-18 14:00:00.000000

"""
from alembic import op
import sqlalchemy as sa


revision = 'b8d4e27c1a05'
down_revision = 'a7c3f19b2d04'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        'users',
        sa.Column('daily_goal_minutes', sa.Integer(), nullable=False, server_default='20'),
    )


def downgrade() -> None:
    op.drop_column('users', 'daily_goal_minutes')
