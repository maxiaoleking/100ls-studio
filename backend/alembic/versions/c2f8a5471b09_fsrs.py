"""fsrs: review_items 增加调度列，并按旧阶梯粗估存量卡片的初始稳定度

Revision ID: c2f8a5471b09
Revises: a1d9e6f4c702
Create Date: 2026-10-04 21:10:00.000000

"""
from alembic import op
import sqlalchemy as sa


revision = 'c2f8a5471b09'
down_revision = 'a1d9e6f4c702'
branch_labels = None
depends_on = None

# 旧的固定间隔阶梯（天）：review_count -> 上次复习到下次复习的间隔。
# 用它给存量卡片估一个初始 stability，迁移后不会因为 FSRS 重新开始而丢掉已有进度。
_BACKFILL = """
    UPDATE review_items r
    SET stability = s.stab,
        difficulty = 5.0,
        fsrs_state = 3,
        last_reviewed_at = COALESCE(
            r.next_review_at - s.stab * interval '1 day',
            r.updated_at
        )
    FROM (
        SELECT id,
               CASE
                   WHEN review_count = 1 THEN 1.0
                   WHEN review_count = 2 THEN 3.0
                   WHEN review_count = 3 THEN 7.0
                   WHEN review_count = 4 THEN 14.0
                   ELSE 30.0
               END AS stab
        FROM review_items
        WHERE review_count > 0 AND state <> 'mastered'
    ) s
    WHERE r.id = s.id
"""


def upgrade() -> None:
    op.add_column('review_items', sa.Column('stability', sa.Float(), nullable=True))
    op.add_column('review_items', sa.Column('difficulty', sa.Float(), nullable=True))
    op.add_column('review_items', sa.Column('fsrs_state', sa.Integer(), nullable=True))
    op.add_column('review_items', sa.Column('fsrs_step', sa.Integer(), nullable=True))
    op.add_column(
        'review_items',
        sa.Column('lapses', sa.Integer(), nullable=False, server_default='0'),
    )
    op.add_column('review_items', sa.Column('last_grade', sa.String(8), nullable=True))
    op.add_column(
        'review_items',
        sa.Column('last_reviewed_at', sa.DateTime(timezone=True), nullable=True),
    )
    op.execute(_BACKFILL)


def downgrade() -> None:
    op.drop_column('review_items', 'last_reviewed_at')
    op.drop_column('review_items', 'last_grade')
    op.drop_column('review_items', 'lapses')
    op.drop_column('review_items', 'fsrs_step')
    op.drop_column('review_items', 'fsrs_state')
    op.drop_column('review_items', 'difficulty')
    op.drop_column('review_items', 'stability')
