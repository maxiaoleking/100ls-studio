"""gamification: shadowing scores, XP ledger, streak freeze, pass gate

Revision ID: d7f1a2c3b4e5
Revises: c5d9e47a1b38
Create Date: 2026-10-04 12:00:00.000000

"""
from alembic import op
import sqlalchemy as sa


revision = 'd7f1a2c3b4e5'
down_revision = 'c5d9e47a1b38'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        'users',
        sa.Column('streak_freeze_count', sa.Integer(), nullable=False, server_default='1'),
    )
    op.add_column(
        'user_sentence_progress',
        sa.Column('shadow_score', sa.Float(), nullable=True),
    )
    op.add_column(
        'user_sentence_progress',
        sa.Column('passed_at', sa.DateTime(timezone=True), nullable=True),
    )

    op.create_table(
        'pronunciation_scores',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id'), nullable=False),
        sa.Column('sentence_id', sa.Integer(), sa.ForeignKey('sentences.id'), nullable=False),
        sa.Column('lesson_id', sa.Integer(), sa.ForeignKey('lessons.id'), nullable=True),
        sa.Column('recording_id', sa.Integer(), sa.ForeignKey('recordings.id'), nullable=True),
        sa.Column('total', sa.Integer(), nullable=False),
        sa.Column('coverage', sa.Float(), nullable=False, server_default='0'),
        sa.Column('timing', sa.Float(), nullable=False, server_default='0'),
        sa.Column('pause', sa.Float(), nullable=False, server_default='0'),
        sa.Column('pron', sa.Float(), nullable=False, server_default='0'),
        sa.Column('rate_ratio', sa.Float(), nullable=False, server_default='0'),
        sa.Column('ref_duration_ms', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('user_duration_ms', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('issues_json', sa.Text(), nullable=False, server_default=''),
        sa.Column('engine', sa.String(32), nullable=False, server_default='offline_dtw'),
        sa.Column('passed', sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index('ix_pronunciation_scores_user_id', 'pronunciation_scores', ['user_id'])
    op.create_index('ix_pronunciation_scores_sentence_id', 'pronunciation_scores', ['sentence_id'])
    op.create_index('ix_pronunciation_scores_lesson_id', 'pronunciation_scores', ['lesson_id'])
    op.create_index('ix_pronunciation_scores_total', 'pronunciation_scores', ['total'])
    op.create_index('ix_pronunciation_scores_passed', 'pronunciation_scores', ['passed'])
    op.create_index('ix_pronunciation_scores_created_at', 'pronunciation_scores', ['created_at'])

    op.create_table(
        'xp_events',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id'), nullable=False),
        sa.Column('source', sa.String(32), nullable=False),
        sa.Column('amount', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('ref_type', sa.String(16), nullable=True),
        sa.Column('ref_id', sa.Integer(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index('ix_xp_events_user_id', 'xp_events', ['user_id'])
    op.create_index('ix_xp_events_source', 'xp_events', ['source'])
    op.create_index('ix_xp_events_created_at', 'xp_events', ['created_at'])

    op.create_table(
        'streak_events',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id'), nullable=False),
        sa.Column('kind', sa.String(16), nullable=False),
        sa.Column('for_day', sa.Date(), nullable=True),
        sa.Column('amount', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('note', sa.String(128), nullable=False, server_default=''),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint('user_id', 'kind', 'for_day', name='uq_streak_event'),
    )
    op.create_index('ix_streak_events_user_id', 'streak_events', ['user_id'])
    op.create_index('ix_streak_events_kind', 'streak_events', ['kind'])
    op.create_index('ix_streak_events_created_at', 'streak_events', ['created_at'])


def downgrade() -> None:
    op.drop_table('streak_events')
    op.drop_table('xp_events')
    op.drop_table('pronunciation_scores')
    op.drop_column('user_sentence_progress', 'passed_at')
    op.drop_column('user_sentence_progress', 'shadow_score')
    op.drop_column('users', 'streak_freeze_count')
