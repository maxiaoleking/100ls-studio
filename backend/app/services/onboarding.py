"""新手引导：按学习目标 + 3 句跟读采样分推荐起始 Level。

计划 2.5 会把这里的粗粒度偏移升级为正式 CEFR 定级题组，届时只改本模块。
"""

from sqlalchemy import func
from sqlalchemy.orm import Session

from ..models import Course, Lesson, Level, Sentence

GOAL_SHIFT = {"daily_conversation": 0, "media_shadowing": 1, "exam": 2}
SAMPLE_COUNT = 3
SAMPLE_MIN_MS = 900
SAMPLE_MAX_MS = 4000


def levels_with_content(db: Session) -> list[Level]:
    """Levels that actually have at least one sentence to study, in path order."""
    return (
        db.query(Level)
        .join(Course, Course.level_id == Level.id)
        .join(Lesson, Lesson.course_id == Course.id)
        .join(Sentence, Sentence.lesson_id == Lesson.id)
        .group_by(Level.id)
        .having(func.count(Sentence.id) > 0)
        .order_by(Level.order)
        .all()
    )


def first_lesson(db: Session, level: Level) -> Lesson | None:
    return (
        db.query(Lesson)
        .join(Course, Lesson.course_id == Course.id)
        .join(Sentence, Sentence.lesson_id == Lesson.id)
        .filter(Course.level_id == level.id)
        .group_by(Lesson.id)
        .order_by(func.min(Course.order), func.min(Lesson.order))
        .first()
    )


def score_shift(avg_score: float | None) -> int:
    if avg_score is None:
        return 0
    if avg_score >= 85:
        return 1
    if avg_score < 55:
        return -1
    return 0


def resolve(db: Session, level_id: int) -> tuple[Level, Lesson] | None:
    """A user-picked starting level, accepted only if it is actually studyable."""
    for level in levels_with_content(db):
        if level.id != level_id:
            continue
        lesson = first_lesson(db, level)
        return (level, lesson) if lesson else None
    return None


def recommend(
    db: Session, goal: str, avg_score: float | None = None
) -> tuple[Level, Lesson] | None:
    levels = levels_with_content(db)
    if not levels:
        return None
    index = max(0, min(len(levels) - 1, GOAL_SHIFT.get(goal, 0) + score_shift(avg_score)))
    for level in [levels[index], *levels[index + 1:], *levels[:index]]:
        lesson = first_lesson(db, level)
        if lesson is not None:
            return level, lesson
    return None


def pick_samples(db: Session, lesson: Lesson, n: int = SAMPLE_COUNT) -> list[Sentence]:
    """Short, speakable lines first — a sample should not be a tongue-twister."""
    rows = (
        db.query(Sentence)
        .filter(Sentence.lesson_id == lesson.id)
        .order_by(Sentence.start_ms)
        .all()
    )
    easy = [
        s
        for s in rows
        if SAMPLE_MIN_MS <= s.end_ms - s.start_ms <= SAMPLE_MAX_MS and s.text_en.strip()
    ]
    chosen = sorted(easy, key=lambda s: s.end_ms - s.start_ms)[:n]
    if len(chosen) < n:
        taken = {s.id for s in chosen}
        chosen += [s for s in rows if s.id not in taken and s.text_en.strip()][: n - len(chosen)]
    return chosen
