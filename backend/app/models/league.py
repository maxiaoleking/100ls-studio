from datetime import date, datetime

from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from ..db import Base
from .base import PKMixin, TimestampMixin


class LeagueMembership(PKMixin, TimestampMixin, Base):
    """一个人在联赛里的当前状态。段位是可变指针，所以只存「现在第几段 + 结算到哪一周」。"""

    __tablename__ = "league_memberships"
    __table_args__ = (UniqueConstraint("user_id", name="uq_league_membership"),)

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True, unique=True)
    tier: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    settled_through: Mapped[date | None] = mapped_column(Date, nullable=True)


class LeagueStanding(PKMixin, Base):
    """一个自然周的结算结果 = 历史事实，写一次不再改。榜单当前周不落库，现算。"""

    __tablename__ = "league_standings"
    __table_args__ = (UniqueConstraint("user_id", "week_start", name="uq_league_standing"),)

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    week_start: Mapped[date] = mapped_column(Date, index=True)
    tier_start: Mapped[int] = mapped_column(Integer, default=0)
    tier_end: Mapped[int] = mapped_column(Integer, default=0)
    xp: Mapped[int] = mapped_column(Integer, default=0)
    passes: Mapped[int] = mapped_column(Integer, default=0)
    rank: Mapped[int | None] = mapped_column(Integer, nullable=True)
    group_size: Mapped[int] = mapped_column(Integer, default=0)
    promoted: Mapped[bool] = mapped_column(Boolean, default=False)
    demoted: Mapped[bool] = mapped_column(Boolean, default=False)
    change_note: Mapped[str] = mapped_column(String(96), default="")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), index=True, server_default=func.now()
    )
