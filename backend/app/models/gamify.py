from datetime import date, datetime

from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from ..db import Base
from .base import PKMixin


class PronunciationScore(PKMixin, Base):
    """One shadowing attempt. `engine` keeps the scorer swappable (offline DTW today,
    a phoneme provider later) without touching the write path."""

    __tablename__ = "pronunciation_scores"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    sentence_id: Mapped[int] = mapped_column(ForeignKey("sentences.id"), index=True)
    lesson_id: Mapped[int | None] = mapped_column(ForeignKey("lessons.id"), index=True, nullable=True)
    recording_id: Mapped[int | None] = mapped_column(
        ForeignKey("recordings.id", use_alter=True), nullable=True
    )
    total: Mapped[int] = mapped_column(Integer, index=True)
    coverage: Mapped[float] = mapped_column(Float, default=0.0)
    timing: Mapped[float] = mapped_column(Float, default=0.0)
    pause: Mapped[float] = mapped_column(Float, default=0.0)
    pron: Mapped[float] = mapped_column(Float, default=0.0)
    rate_ratio: Mapped[float] = mapped_column(Float, default=0.0)
    ref_duration_ms: Mapped[int] = mapped_column(Integer, default=0)
    user_duration_ms: Mapped[int] = mapped_column(Integer, default=0)
    issues_json: Mapped[str] = mapped_column(Text, default="")
    engine: Mapped[str] = mapped_column(String(32), default="offline_dtw")
    passed: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), index=True, server_default=func.now()
    )


class XpEvent(PKMixin, Base):
    __tablename__ = "xp_events"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    source: Mapped[str] = mapped_column(String(32), index=True)
    amount: Mapped[int] = mapped_column(Integer, default=0)
    ref_type: Mapped[str | None] = mapped_column(String(16), nullable=True)
    ref_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), index=True, server_default=func.now()
    )


class AchievementBadge(PKMixin, Base):
    """一枚已点亮的徽章。只写一次：徽章是历史事实，指标回落也不收回。"""

    __tablename__ = "achievement_badges"
    __table_args__ = (UniqueConstraint("user_id", "key", name="uq_achievement_badge"),)

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    key: Mapped[str] = mapped_column(String(32), index=True)
    metric_value: Mapped[float] = mapped_column(Float, default=0.0)
    earned_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), index=True, server_default=func.now()
    )


class StreakEvent(PKMixin, Base):
    """Ledger of freeze cards. `for_day` is the day a used card stands in for, so the
    protected day counts toward the streak without faking a learning_statistics row."""

    __tablename__ = "streak_events"
    __table_args__ = (UniqueConstraint("user_id", "kind", "for_day", name="uq_streak_event"),)

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    kind: Mapped[str] = mapped_column(String(16), index=True)  # freeze_used | freeze_earned
    for_day: Mapped[date | None] = mapped_column(Date, nullable=True)
    amount: Mapped[int] = mapped_column(Integer, default=0)
    note: Mapped[str] = mapped_column(String(128), default="")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), index=True, server_default=func.now()
    )
