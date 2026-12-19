"""FSRS 复习调度（升级计划 2.3）：用官方 py-fsrs 替换固定间隔阶梯。

句子卡与生词卡走同一套调度；跟读过关分自动映射成 FSRS 四档评级，
复习页的手动四档覆盖它。参数按目标保持率 0.9，间隔按天为最小粒度。
"""

from datetime import datetime, timedelta, timezone

from fsrs import Card, Rating, Scheduler, State
from sqlalchemy.orm import Session

from ..models import ReviewItem

QUALITY_RATING: dict[str, Rating] = {
    "again": Rating.Again,
    "hard": Rating.Hard,
    "good": Rating.Good,
    "easy": Rating.Easy,
}
RATING_QUALITY: dict[int, str] = {int(v): k for k, v in QUALITY_RATING.items()}

MAX_INTERVAL_DAYS = 365
# mastery_score 是"这张卡有多稳"的展示值：稳定度到这个天数即视为满分
MASTERY_REFERENCE_DAYS = 30.0
# 听写比跟读严一档：能写对才算真会（升级计划 2.4）
ONE_STEP_DOWN = {
    Rating.Easy: Rating.Good,
    Rating.Good: Rating.Hard,
    Rating.Hard: Rating.Again,
    Rating.Again: Rating.Again,
}

scheduler = Scheduler(
    desired_retention=0.9,
    learning_steps=(timedelta(days=1),),
    relearning_steps=(timedelta(days=1),),
    maximum_interval=MAX_INTERVAL_DAYS,
    # 关掉 fuzz：同一批复习每次给出相同间隔，测试与回归才可复现
    enable_fuzzing=False,
)


def rating_from_score(total: float, *, strict: bool = False) -> Rating:
    """跟读评分 → FSRS 评级（≥90 Easy / 70-89 Good / 60-69 Hard / <60 Again）。

    strict 把档位整体下压一级，供听写这种更硬的检验使用。
    """
    if total >= 90:
        base = Rating.Easy
    elif total >= 70:
        base = Rating.Good
    elif total >= 60:
        base = Rating.Hard
    else:
        base = Rating.Again
    return ONE_STEP_DOWN[base] if strict else base


def to_card(item: ReviewItem, now: datetime) -> Card:
    """把库里的卡片还原成 FSRS Card；没有调度参数的老卡片从 Learning 起步。"""
    due = _aware(item.next_review_at) or now
    if item.stability is None or item.difficulty is None:
        return Card(
            card_id=item.id,
            state=State.Learning,
            step=None,
            stability=None,
            difficulty=None,
            due=due,
            last_review=None,
        )
    state = State(item.fsrs_state) if item.fsrs_state is not None else State.Review
    return Card(
        card_id=item.id,
        state=state,
        step=item.fsrs_step,
        stability=item.stability,
        difficulty=item.difficulty,
        due=due,
        last_review=_aware(item.last_reviewed_at),
    )


def _aware(dt: datetime | None) -> datetime | None:
    """SQLite 读回来的是 naive 时间；FSRS 的减法要求两边都带时区。"""
    if dt is None:
        return None
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt


def display_state(card: Card) -> str:
    if card.state is State.Review:
        return "familiar"
    return "learning"


def apply_rating(item: ReviewItem, rating: Rating, now: datetime) -> None:
    """跑一次 FSRS 并把结果写回卡片（不落库，由调用方 commit）。"""
    card, _ = scheduler.review_card(to_card(item, now), rating, now)
    item.stability = card.stability
    item.difficulty = card.difficulty
    item.fsrs_state = int(card.state)
    item.fsrs_step = card.step
    item.next_review_at = card.due
    item.last_reviewed_at = now
    item.last_grade = RATING_QUALITY[int(rating)]
    item.review_count += 1
    if rating is Rating.Again:
        item.lapses += 1
    item.state = display_state(card)
    item.mastery_score = min(1.0, (card.stability or 0.0) / MASTERY_REFERENCE_DAYS)


def schedule_score_grade(
    db: Session,
    item: ReviewItem,
    total: float,
    now: datetime | None = None,
    *,
    strict: bool = False,
) -> bool:
    """练习分数驱动调度；同一张卡一天只认一次，避免反复跟读把间隔吹长。"""
    now = now or datetime.now(timezone.utc)
    last = _aware(item.last_reviewed_at)
    if last is not None:
        if last.astimezone().date() == now.astimezone().date():
            return False
    apply_rating(item, rating_from_score(total, strict=strict), now)
    db.add(item)
    return True
