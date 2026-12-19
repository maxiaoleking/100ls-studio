"""onboarding: user goal + level eta/preview for 新手引导与空状态文案

Revision ID: a1d9e6f4c702
Revises: f3b7c92a5d18
Create Date: 2026-10-04 20:10:00.000000

"""
from alembic import op
import sqlalchemy as sa


revision = 'a1d9e6f4c702'
down_revision = 'f3b7c92a5d18'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        'users',
        sa.Column('goal', sa.String(32), nullable=False, server_default=''),
    )
    op.add_column(
        'users',
        sa.Column('onboarded_at', sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        'levels',
        sa.Column('eta', sa.String(64), nullable=False, server_default=''),
    )
    op.add_column(
        'levels',
        sa.Column('preview', sa.String(255), nullable=False, server_default=''),
    )
    # 老用户不补这个标记，上线当天会被引导页拦在门外；只有新注册账号才走引导。
    op.execute("UPDATE users SET onboarded_at = now() WHERE onboarded_at IS NULL")


def downgrade() -> None:
    op.drop_column('levels', 'preview')
    op.drop_column('levels', 'eta')
    op.drop_column('users', 'onboarded_at')
    op.drop_column('users', 'goal')
