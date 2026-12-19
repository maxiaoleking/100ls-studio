"""vocab context: sentence_id + timestamp_sec for 划词收藏回跳原片

Revision ID: f3b7c92a5d18
Revises: d7f1a2c3b4e5
Create Date: 2026-10-04 19:40:00.000000

"""
from alembic import op
import sqlalchemy as sa


revision = 'f3b7c92a5d18'
down_revision = 'd7f1a2c3b4e5'
branch_labels = None
depends_on = None

_COLS = (
    ('vocabulary', 'ix_vocabulary_sentence_id'),
    ('phrases', 'ix_phrases_sentence_id'),
)


def upgrade() -> None:
    for table, _ in _COLS:
        op.add_column(
            table,
            sa.Column(
                'sentence_id',
                sa.Integer(),
                sa.ForeignKey('sentences.id', ondelete='SET NULL'),
                nullable=True,
            ),
        )
        op.add_column(
            table,
            sa.Column('timestamp_sec', sa.Integer(), nullable=False, server_default='0'),
        )
    for table, idx in _COLS:
        op.create_index(idx, table, ['sentence_id'])


def downgrade() -> None:
    for table, idx in _COLS:
        op.drop_index(idx, table_name=table)
        op.drop_column(table, 'timestamp_sec')
        op.drop_column(table, 'sentence_id')
