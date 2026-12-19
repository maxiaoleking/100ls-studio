"""weekly league: tier pointer + settled week rows

Revision ID: d6b3c90f4a21
Revises: b4e8a17c2d63
Create Date: 2026-10-05 16:00:00.000000

"""
from alembic import op
import sqlalchemy as sa


revision = 'd6b3c90f4a21'
down_revision = 'b4e8a17c2d63'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'league_memberships',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id'), nullable=False),
        sa.Column('tier', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('settled_through', sa.Date(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint('user_id', name='uq_league_membership'),
    )
    op.create_index('ix_league_memberships_user_id', 'league_memberships', ['user_id'])

    op.create_table(
        'league_standings',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id'), nullable=False),
        sa.Column('week_start', sa.Date(), nullable=False),
        sa.Column('tier_start', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('tier_end', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('xp', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('passes', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('rank', sa.Integer(), nullable=True),
        sa.Column('group_size', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('promoted', sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column('demoted', sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column('change_note', sa.String(96), nullable=False, server_default=''),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint('user_id', 'week_start', name='uq_league_standing'),
    )
    op.create_index('ix_league_standings_user_id', 'league_standings', ['user_id'])
    op.create_index('ix_league_standings_week_start', 'league_standings', ['week_start'])
    op.create_index('ix_league_standings_created_at', 'league_standings', ['created_at'])


def downgrade() -> None:
    op.drop_table('league_standings')
    op.drop_table('league_memberships')
