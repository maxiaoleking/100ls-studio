from datetime import datetime

from sqlalchemy import DateTime, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from ..db import Base
from .base import PKMixin, TimestampMixin


class User(PKMixin, TimestampMixin, Base):
    __tablename__ = "users"

    username: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    display_name: Mapped[str] = mapped_column(String(64), default="")
    role: Mapped[str] = mapped_column(String(16), default="learner")
    daily_goal_minutes: Mapped[int] = mapped_column(Integer, default=20, server_default="20")
    streak_freeze_count: Mapped[int] = mapped_column(Integer, default=1, server_default="1")
    goal: Mapped[str] = mapped_column(String(32), default="", server_default="")
    onboarded_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
