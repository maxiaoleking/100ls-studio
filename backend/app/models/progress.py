from datetime import date, datetime

from sqlalchemy import (
    Date,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from ..db import Base
from .base import PKMixin, TimestampMixin


class UserLessonProgress(PKMixin, TimestampMixin, Base):
    __tablename__ = "user_progress"
    __table_args__ = (UniqueConstraint("user_id", "lesson_id", name="uq_progress_user_lesson"),)

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    lesson_id: Mapped[int] = mapped_column(ForeignKey("lessons.id"), index=True)
    state: Mapped[str] = mapped_column(String(16), default="new")  # new | learning | completed
    last_position_ms: Mapped[int] = mapped_column(Integer, default=0)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class UserSentenceProgress(PKMixin, TimestampMixin, Base):
    __tablename__ = "user_sentence_progress"
    __table_args__ = (UniqueConstraint("user_id", "sentence_id", name="uq_sentence_progress"),)

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    sentence_id: Mapped[int] = mapped_column(ForeignKey("sentences.id"), index=True)
    listen_count: Mapped[int] = mapped_column(Integer, default=0)
    repeat_count: Mapped[int] = mapped_column(Integer, default=0)
    shadow_count: Mapped[int] = mapped_column(Integer, default=0)
    dictation_count: Mapped[int] = mapped_column(Integer, default=0)
    dictation_score: Mapped[float | None] = mapped_column(Float, nullable=True)
    shadow_score: Mapped[float | None] = mapped_column(Float, nullable=True)
    passed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    mastery: Mapped[int] = mapped_column(Integer, default=0)  # 0-5
    last_practiced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class PracticeSession(PKMixin, Base):
    __tablename__ = "practice_sessions"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    activity: Mapped[str] = mapped_column(String(16), index=True)
    # listening | shadowing | dictation | repeat | review | reading
    lesson_id: Mapped[int | None] = mapped_column(ForeignKey("lessons.id"), index=True, nullable=True)
    sentence_id: Mapped[int | None] = mapped_column(ForeignKey("sentences.id"), index=True, nullable=True)
    recording_id: Mapped[int | None] = mapped_column(ForeignKey("recordings.id", use_alter=True), nullable=True)
    duration_ms: Mapped[int] = mapped_column(Integer, default=0)
    score: Mapped[float | None] = mapped_column(Float, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), index=True, server_default=func.now()
    )


class Recording(PKMixin, TimestampMixin, Base):
    __tablename__ = "recordings"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    sentence_id: Mapped[int | None] = mapped_column(ForeignKey("sentences.id"), index=True, nullable=True)
    lesson_id: Mapped[int | None] = mapped_column(ForeignKey("lessons.id"), index=True, nullable=True)
    activity: Mapped[str] = mapped_column(String(16), default="repeat")
    file_path: Mapped[str] = mapped_column(String(1024))
    mime_type: Mapped[str] = mapped_column(String(64), default="audio/webm")
    duration_ms: Mapped[int] = mapped_column(Integer, default=0)
    size_bytes: Mapped[int] = mapped_column(Integer, default=0)


class ReviewItem(PKMixin, TimestampMixin, Base):
    __tablename__ = "review_items"
    __table_args__ = (UniqueConstraint("user_id", "item_type", "item_id", name="uq_review_item"),)

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    item_type: Mapped[str] = mapped_column(String(16), index=True)  # sentence | vocabulary | phrase | pattern
    item_id: Mapped[int] = mapped_column(Integer)
    state: Mapped[str] = mapped_column(String(16), default="new")  # new | learning | familiar | mastered
    review_count: Mapped[int] = mapped_column(Integer, default=0)
    mastery_score: Mapped[float] = mapped_column(Float, default=0.0)
    next_review_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True, nullable=True)
    # FSRS 调度状态（升级计划 2.3）；stability 为空表示还没被调度过，从 Learning 起步
    stability: Mapped[float | None] = mapped_column(Float, nullable=True)
    difficulty: Mapped[float | None] = mapped_column(Float, nullable=True)
    fsrs_state: Mapped[int | None] = mapped_column(Integer, nullable=True)
    fsrs_step: Mapped[int | None] = mapped_column(Integer, nullable=True)
    lapses: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    last_grade: Mapped[str | None] = mapped_column(String(8), nullable=True)
    last_reviewed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )


class LearningStatistics(PKMixin, TimestampMixin, Base):
    __tablename__ = "learning_statistics"
    __table_args__ = (UniqueConstraint("user_id", "day", name="uq_stats_user_day"),)

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    day: Mapped[date] = mapped_column(Date, index=True)
    seconds_listening: Mapped[int] = mapped_column(Integer, default=0)
    seconds_speaking: Mapped[int] = mapped_column(Integer, default=0)
    seconds_shadowing: Mapped[int] = mapped_column(Integer, default=0)
    sentences_studied: Mapped[int] = mapped_column(Integer, default=0)
    recordings_count: Mapped[int] = mapped_column(Integer, default=0)
    reviews_done: Mapped[int] = mapped_column(Integer, default=0)
    language_code: Mapped[str] = mapped_column(String(16), default="en", server_default="en")
