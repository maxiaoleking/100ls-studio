from datetime import date, datetime, timedelta, timezone

from sqlalchemy.orm import Session

from ..models import LearningStatistics, UserSentenceProgress


def bump_daily_stats(
    db: Session,
    user_id: int,
    *,
    seconds_listening: int = 0,
    seconds_speaking: int = 0,
    seconds_shadowing: int = 0,
    sentences_studied: int = 0,
    recordings_count: int = 0,
    reviews_done: int = 0,
) -> LearningStatistics:
    today = datetime.now(timezone.utc).date()
    row = (
        db.query(LearningStatistics)
        .filter_by(user_id=user_id, day=today)
        .one_or_none()
    )
    if row is None:
        row = LearningStatistics(user_id=user_id, day=today)
        db.add(row)
        db.flush()
    row.seconds_listening += seconds_listening
    row.seconds_speaking += seconds_speaking
    row.seconds_shadowing += seconds_shadowing
    row.sentences_studied += sentences_studied
    row.recordings_count += recordings_count
    row.reviews_done += reviews_done
    return row


def compute_mastery(p: UserSentenceProgress) -> int:
    """0-5 heuristic from practice counts; AI scoring can override later."""
    score = 0
    if p.listen_count >= 2:
        score += 1
    if p.listen_count >= 5:
        score += 1
    if p.repeat_count >= 2:
        score += 1
    if p.shadow_count >= 1:
        score += 1
    if p.shadow_count >= 3:
        score += 1
    if (p.dictation_score or 0) >= 0.8:
        score += 1
    return min(score, 5)


def compute_streak(days: list[date]) -> int:
    """Consecutive days ending today (or yesterday if today not yet studied)."""
    if not days:
        return 0
    dayset = set(days)
    today = datetime.now(timezone.utc).date()
    cursor = today if today in dayset else today - timedelta(days=1)
    if cursor not in dayset:
        return 0
    streak = 0
    while cursor in dayset:
        streak += 1
        cursor -= timedelta(days=1)
    return streak
