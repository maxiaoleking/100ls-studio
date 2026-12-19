"""Retention layer: shadowing pass gate, XP ledger, daily tasks, streak freeze cards.

All day buckets use UTC, matching services/stats.bump_daily_stats, so a task counter and
the learning_statistics row for the same day can never disagree.
"""

import json
from datetime import date, datetime, timedelta, timezone

from sqlalchemy import func
from sqlalchemy.orm import Session

from ..config import get_settings
from ..models import (
    LearningStatistics,
    PracticeSession,
    PronunciationScore,
    ReviewItem,
    StreakEvent,
    User,
    UserSentenceProgress,
    XpEvent,
)
from .stats import bump_daily_stats, compute_mastery, compute_streak
from .srs import schedule_score_grade

SHADOW_XP = 3
DICTATION_XP = 4
REVIEW_CLEAR_XP = 20

# key, label, target sentences (or 1 for the day-level task)
DAILY_TASKS: list[tuple[str, str, int]] = [
    ("shadow_pass", "跟读过关", 10),
    ("dictation", "听写完成", 5),
    ("review_clear", "复习队列清零", 1),
]


def _today() -> date:
    return datetime.now(timezone.utc).date()


def _day_start() -> datetime:
    return datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)


def pass_threshold() -> int:
    return get_settings().pass_threshold


def award_xp(
    db: Session,
    user_id: int,
    source: str,
    amount: int,
    *,
    ref_type: str | None = None,
    ref_id: int | None = None,
) -> XpEvent:
    row = XpEvent(user_id=user_id, source=source, amount=amount, ref_type=ref_type, ref_id=ref_id)
    db.add(row)
    return row


def xp_totals(db: Session, user_id: int) -> tuple[int, int]:
    """(lifetime, today)."""
    total = db.query(func.coalesce(func.sum(XpEvent.amount), 0)).filter(
        XpEvent.user_id == user_id
    ).scalar() or 0
    today = db.query(func.coalesce(func.sum(XpEvent.amount), 0)).filter(
        XpEvent.user_id == user_id, XpEvent.created_at >= _day_start()
    ).scalar() or 0
    return int(total), int(today)


def sentence_card(
    db: Session, user_id: int, sentence_id: int, *, create: bool
) -> ReviewItem | None:
    """句子的复习卡；跟读过关与听写错句都往同一张卡上记账。"""
    card = (
        db.query(ReviewItem)
        .filter_by(user_id=user_id, item_type="sentence", item_id=sentence_id)
        .one_or_none()
    )
    if card is None and create:
        card = ReviewItem(
            user_id=user_id,
            item_type="sentence",
            item_id=sentence_id,
            state="new",
            next_review_at=datetime.now(timezone.utc),
        )
        db.add(card)
        db.flush()
    return card


def grade_sentence_card(
    db: Session,
    user_id: int,
    sentence_id: int,
    total: float,
    *,
    create: bool,
    strict: bool = False,
) -> ReviewItem | None:
    """把一次练习分数记到句子卡上（FSRS 一天只认一次）。"""
    card = sentence_card(db, user_id, sentence_id, create=create)
    if card is not None:
        schedule_score_grade(db, card, total, strict=strict)
    return card


def record_shadow_attempt(
    db: Session,
    user: User,
    *,
    sentence_id: int,
    lesson_id: int | None,
    recording_id: int | None,
    total: int,
    coverage: float,
    timing: float,
    pause: float,
    pron: float,
    rate_ratio: float,
    ref_duration_ms: int,
    user_duration_ms: int,
    issues: list[dict],
    engine: str,
) -> tuple[PronunciationScore, bool]:
    """Store one scored attempt and book it as shadowing practice. This is the single
    writer for a scored shadowing run: XP is paid only on the first pass of a sentence,
    so replaying an already-passed line cannot farm the daily task."""
    passed = total >= pass_threshold()
    score = PronunciationScore(
        user_id=user.id,
        sentence_id=sentence_id,
        lesson_id=lesson_id,
        recording_id=recording_id,
        total=total,
        coverage=coverage,
        timing=timing,
        pause=pause,
        pron=pron,
        rate_ratio=rate_ratio,
        ref_duration_ms=ref_duration_ms,
        user_duration_ms=user_duration_ms,
        issues_json=json.dumps(issues, ensure_ascii=False) if issues else "",
        engine=engine,
        passed=passed,
    )
    db.add(score)

    sp = (
        db.query(UserSentenceProgress)
        .filter_by(user_id=user.id, sentence_id=sentence_id)
        .one_or_none()
    )
    first_touch = sp is None
    if sp is None:
        sp = UserSentenceProgress(user_id=user.id, sentence_id=sentence_id)
        db.add(sp)
        db.flush()

    sp.shadow_count += 1
    sp.shadow_score = max(sp.shadow_score or 0.0, float(total))
    sp.last_practiced_at = datetime.now(timezone.utc)
    first_pass = passed and sp.passed_at is None
    if first_pass:
        sp.passed_at = datetime.now(timezone.utc)

    # 计划 2.3：过关分自动转 FSRS 评级，句子卡的复习时间由此不再走固定阶梯
    grade_sentence_card(db, user.id, sentence_id, float(total), create=first_pass)
    sp.mastery = compute_mastery(sp)

    db.add(
        PracticeSession(
            user_id=user.id,
            activity="shadowing",
            lesson_id=lesson_id,
            sentence_id=sentence_id,
            duration_ms=ref_duration_ms,
            score=total / 100.0,
        )
    )
    bump_daily_stats(
        db,
        user.id,
        seconds_shadowing=max(ref_duration_ms // 1000, 0),
        sentences_studied=1 if first_touch else 0,
    )

    if first_pass:
        award_xp(db, user.id, "shadow_pass", SHADOW_XP, ref_type="sentence", ref_id=sentence_id)
    return score, first_pass


def mark_review_cleared(db: Session, user_id: int) -> None:
    """Pay the queue-clear bonus at most once per day."""
    already = (
        db.query(XpEvent.id)
        .filter(
            XpEvent.user_id == user_id,
            XpEvent.source == "review_clear",
            XpEvent.created_at >= _day_start(),
        )
        .first()
    )
    if already:
        return
    award_xp(db, user_id, "review_clear", REVIEW_CLEAR_XP)


def reviews_due(db: Session, user_id: int) -> int:
    now = datetime.now(timezone.utc)
    return (
        db.query(func.count(ReviewItem.id))
        .filter(
            ReviewItem.user_id == user_id,
            ReviewItem.state != "mastered",
            (ReviewItem.next_review_at.is_(None)) | (ReviewItem.next_review_at <= now),
        ).scalar()
        or 0
    )


def task_progress(db: Session, user_id: int) -> dict[str, int]:
    start = _day_start()
    # distinct sentences, matching the XP rule below: replaying one line can't fill the task
    shadow = (
        db.query(func.count(func.distinct(PronunciationScore.sentence_id)))
        .filter(
            PronunciationScore.user_id == user_id,
            PronunciationScore.passed.is_(True),
            PronunciationScore.created_at >= start,
        ).scalar()
        or 0
    )
    dictation = (
        db.query(func.count(func.distinct(PracticeSession.sentence_id)))
        .filter(
            PracticeSession.user_id == user_id,
            PracticeSession.activity == "dictation",
            PracticeSession.created_at >= start,
        ).scalar()
        or 0
    )
    reviewed = (
        db.query(func.coalesce(func.sum(LearningStatistics.reviews_done), 0))
        .filter_by(user_id=user_id, day=_today())
        .scalar()
        or 0
    )
    cleared = 1 if (reviewed > 0 and reviews_due(db, user_id) == 0) else 0
    return {"shadow_pass": int(shadow), "dictation": int(dictation), "review_clear": cleared}


def studied_days(db: Session, user_id: int) -> set[date]:
    days = {
        row[0]
        for row in db.query(LearningStatistics.day).filter(LearningStatistics.user_id == user_id).all()
    }
    days |= {
        row[0]
        for row in db.query(StreakEvent.for_day).filter(
            StreakEvent.user_id == user_id, StreakEvent.kind == "freeze_used"
        ).all()
        if row[0] is not None
    }
    return days


def resolve_streak(db: Session, user: User) -> dict:
    """Burn one freeze card over a single missed day so the streak survives, then report."""
    days = studied_days(db, user.id)
    today = _today()
    yesterday = today - timedelta(days=1)
    protected: date | None = None

    if today not in days and yesterday not in days and (yesterday - timedelta(days=1)) in days:
        already = (
            db.query(StreakEvent.id)
            .filter_by(user_id=user.id, kind="freeze_used", for_day=yesterday)
            .first()
        )
        if user.streak_freeze_count > 0 and already is None:
            user.streak_freeze_count -= 1
            db.add(
                StreakEvent(
                    user_id=user.id,
                    kind="freeze_used",
                    for_day=yesterday,
                    note="冻结卡保住了昨日连胜",
                )
            )
            days.add(yesterday)
            protected = yesterday

    streak = compute_streak(sorted(days))
    return {
        "streak_days": streak,
        "streak_freeze_count": user.streak_freeze_count,
        "streak_protected_day": protected.isoformat() if protected else None,
        "streak_at_risk": streak > 0 and today not in days,
    }


def redeem_freeze(db: Session, user: User) -> dict:
    s = get_settings()
    total, _ = xp_totals(db, user.id)
    if user.streak_freeze_count >= s.freeze_max:
        raise ValueError(f"冻结卡已满（上限 {s.freeze_max} 张）")
    if total < s.freeze_cost_xp:
        raise ValueError(f"XP 不足，还需 {s.freeze_cost_xp - total} XP")
    award_xp(db, user.id, "freeze_redeem", -s.freeze_cost_xp)
    user.streak_freeze_count += 1
    db.add(StreakEvent(user_id=user.id, kind="freeze_earned", amount=1, note=f"{s.freeze_cost_xp} XP 兑换"))
    return {"streak_freeze_count": user.streak_freeze_count}
