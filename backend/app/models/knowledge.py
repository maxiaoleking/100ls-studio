from sqlalchemy import ForeignKey, JSON, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from ..db import Base
from .base import PKMixin, TimestampMixin


class Vocabulary(PKMixin, TimestampMixin, Base):
    __tablename__ = "vocabulary"
    __table_args__ = (UniqueConstraint("owner_id", "word", name="uq_vocab_owner_word"),)

    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), index=True, nullable=True)
    word: Mapped[str] = mapped_column(String(128), index=True)
    phonetic: Mapped[str] = mapped_column(String(128), default="")
    meaning_zh: Mapped[str] = mapped_column(Text, default="")
    example: Mapped[str] = mapped_column(Text, default="")
    lesson_id: Mapped[int | None] = mapped_column(ForeignKey("lessons.id"), index=True, nullable=True)
    sentence_id: Mapped[int | None] = mapped_column(
        ForeignKey("sentences.id", ondelete="SET NULL"), index=True, nullable=True
    )
    timestamp_sec: Mapped[int] = mapped_column(default=0)


class Phrase(PKMixin, TimestampMixin, Base):
    __tablename__ = "phrases"
    __table_args__ = (UniqueConstraint("owner_id", "text", name="uq_phrase_owner_text"),)

    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), index=True, nullable=True)
    text: Mapped[str] = mapped_column(String(512), index=True)
    meaning_zh: Mapped[str] = mapped_column(Text, default="")
    example: Mapped[str] = mapped_column(Text, default="")
    lesson_id: Mapped[int | None] = mapped_column(ForeignKey("lessons.id"), index=True, nullable=True)
    sentence_id: Mapped[int | None] = mapped_column(
        ForeignKey("sentences.id", ondelete="SET NULL"), index=True, nullable=True
    )
    timestamp_sec: Mapped[int] = mapped_column(default=0)


class SentencePattern(PKMixin, TimestampMixin, Base):
    __tablename__ = "sentence_patterns"
    __table_args__ = (UniqueConstraint("owner_id", "pattern", name="uq_pattern_owner_pattern"),)

    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), index=True, nullable=True)
    pattern: Mapped[str] = mapped_column(String(512), index=True)
    examples: Mapped[list] = mapped_column(JSON, default=list)
    meaning_zh: Mapped[str] = mapped_column(Text, default="")
