"""knowledge owner_id (per-user vocabulary/phrase/pattern)

Revision ID: a7c3f19b2d04
Revises: f6fa60a10766
Create Date: 2026-09-18 12:00:00.000000

"""
from alembic import op
import sqlalchemy as sa


revision = 'a7c3f19b2d04'
down_revision = 'f6fa60a10766'
branch_labels = None
depends_on = None


def upgrade() -> None:
    # ---- vocabulary ----
    op.add_column('vocabulary', sa.Column('owner_id', sa.Integer(), nullable=True))
    op.create_foreign_key('fk_vocabulary_owner', 'vocabulary', 'users', ['owner_id'], ['id'])
    op.create_index('ix_vocabulary_owner_id', 'vocabulary', ['owner_id'], unique=False)
    op.drop_index('ix_vocabulary_word', table_name='vocabulary')
    op.create_index('ix_vocabulary_word', 'vocabulary', ['word'], unique=False)
    op.create_unique_constraint('uq_vocab_owner_word', 'vocabulary', ['owner_id', 'word'])

    # ---- phrases ----
    op.add_column('phrases', sa.Column('owner_id', sa.Integer(), nullable=True))
    op.create_foreign_key('fk_phrases_owner', 'phrases', 'users', ['owner_id'], ['id'])
    op.create_index('ix_phrases_owner_id', 'phrases', ['owner_id'], unique=False)
    op.drop_index('ix_phrases_text', table_name='phrases')
    op.create_index('ix_phrases_text', 'phrases', ['text'], unique=False)
    op.create_unique_constraint('uq_phrase_owner_text', 'phrases', ['owner_id', 'text'])

    # ---- sentence_patterns ----
    op.add_column('sentence_patterns', sa.Column('owner_id', sa.Integer(), nullable=True))
    op.create_foreign_key('fk_patterns_owner', 'sentence_patterns', 'users', ['owner_id'], ['id'])
    op.create_index('ix_sentence_patterns_owner_id', 'sentence_patterns', ['owner_id'], unique=False)
    op.drop_index('ix_sentence_patterns_pattern', table_name='sentence_patterns')
    op.create_index('ix_sentence_patterns_pattern', 'sentence_patterns', ['pattern'], unique=False)
    op.create_unique_constraint('uq_pattern_owner_pattern', 'sentence_patterns', ['owner_id', 'pattern'])


def downgrade() -> None:
    # ---- sentence_patterns ----
    op.drop_constraint('uq_pattern_owner_pattern', 'sentence_patterns', type_='unique')
    op.drop_index('ix_sentence_patterns_pattern', table_name='sentence_patterns')
    op.create_index('ix_sentence_patterns_pattern', 'sentence_patterns', ['pattern'], unique=True)
    op.drop_index('ix_sentence_patterns_owner_id', table_name='sentence_patterns')
    op.drop_constraint('fk_patterns_owner', 'sentence_patterns', type_='foreignkey')
    op.drop_column('sentence_patterns', 'owner_id')

    # ---- phrases ----
    op.drop_constraint('uq_phrase_owner_text', 'phrases', type_='unique')
    op.drop_index('ix_phrases_text', table_name='phrases')
    op.create_index('ix_phrases_text', 'phrases', ['text'], unique=True)
    op.drop_index('ix_phrases_owner_id', table_name='phrases')
    op.drop_constraint('fk_phrases_owner', 'phrases', type_='foreignkey')
    op.drop_column('phrases', 'owner_id')

    # ---- vocabulary ----
    op.drop_constraint('uq_vocab_owner_word', 'vocabulary', type_='unique')
    op.drop_index('ix_vocabulary_word', table_name='vocabulary')
    op.create_index('ix_vocabulary_word', 'vocabulary', ['word'], unique=True)
    op.drop_index('ix_vocabulary_owner_id', table_name='vocabulary')
    op.drop_constraint('fk_vocabulary_owner', 'vocabulary', type_='foreignkey')
    op.drop_column('vocabulary', 'owner_id')
