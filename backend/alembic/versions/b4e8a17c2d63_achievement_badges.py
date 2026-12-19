"""achievement badges: one row per unlocked badge

Revision ID: b4e8a17c2d63
Revises: c2f8a5471b09
Create Date: 2026-10-05 11:00:00.000000

"""
from alembic import op
import sqlalchemy as sa


revision = 'b4e8a17c2d63'
down_revision = 'c2f8a5471b09'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'achievement_badges',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id'), nullable=False),
        sa.Column('key', sa.String(32), nullable=False),
        sa.Column('metric_value', sa.Float(), nullable=False, server_default='0'),
        sa.Column('earned_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint('user_id', 'key', name='uq_achievement_badge'),
    )
    op.create_index('ix_achievement_badges_user_id', 'achievement_badges', ['user_id'])
    op.create_index('ix_achievement_badges_key', 'achievement_badges', ['key'])
    op.create_index('ix_achievement_badges_earned_at', 'achievement_badges', ['earned_at'])


def downgrade() -> None:
    op.drop_table('achievement_badges')
