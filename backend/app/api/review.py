from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import Phrase, ReviewItem, Sentence, SentencePattern, User, Vocabulary
from ..schemas import (
    ReviewAddIn,
    ReviewDoneIn,
    ReviewForecastOut,
    ReviewItemOut,
    ReviewRemoveIn,
)
from ..security import get_current_user
from ..services.gamify import _day_start, mark_review_cleared, reviews_due
from ..services.srs import QUALITY_RATING, apply_rating
from ..services.stats import bump_daily_stats

router = APIRouter(prefix="/review", tags=["review"])


def _preview(db: Session, item: ReviewItem) -> str:
    if item.item_type == "sentence":
        s = db.get(Sentence, item.item_id)
        return s.text_en if s else ""
    if item.item_type == "vocabulary":
        v = db.get(Vocabulary, item.item_id)
        return f"{v.word} — {v.meaning_zh}" if v else ""
    if item.item_type == "phrase":
        p = db.get(Phrase, item.item_id)
        return f"{p.text} — {p.meaning_zh}" if p else ""
    if item.item_type == "pattern":
        sp = db.get(SentencePattern, item.item_id)
        return f"{sp.pattern} — {sp.meaning_zh}" if sp else ""
    return ""


def _out(db: Session, item: ReviewItem) -> ReviewItemOut:
    out = ReviewItemOut.model_validate(item)
    out.preview = _preview(db, item)
    return out


@router.post("/add", response_model=ReviewItemOut)
def add_review_item(
    body: ReviewAddIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)
):
    if body.item_type not in ("sentence", "vocabulary", "phrase", "pattern"):
        raise HTTPException(422, "Invalid item_type")
    existing = (
        db.query(ReviewItem)
        .filter_by(user_id=user.id, item_type=body.item_type, item_id=body.item_id)
        .one_or_none()
    )
    if existing:
        return _out(db, existing)
    item = ReviewItem(
        user_id=user.id,
        item_type=body.item_type,
        item_id=body.item_id,
        state="new",
        next_review_at=datetime.now(timezone.utc),
    )
    db.add(item)
    db.commit()
    db.refresh(item)
    return _out(db, item)


@router.get("/queue", response_model=list[ReviewItemOut])
def review_queue(
    limit: int = 50, db: Session = Depends(get_db), user: User = Depends(get_current_user)
):
    now = datetime.now(timezone.utc)
    items = (
        db.query(ReviewItem)
        .filter(
            ReviewItem.user_id == user.id,
            ReviewItem.state != "mastered",
            (ReviewItem.next_review_at.is_(None)) | (ReviewItem.next_review_at <= now),
        )
        .order_by(ReviewItem.next_review_at.asc().nullsfirst())
        .limit(min(limit, 200))
        .all()
    )
    return [_out(db, i) for i in items]


@router.get("/upcoming", response_model=list[ReviewItemOut])
def review_upcoming(
    limit: int = 10, db: Session = Depends(get_db), user: User = Depends(get_current_user)
):
    """还没到期的卡片：供复习页清空后的「提前复习」入口。"""
    now = datetime.now(timezone.utc)
    items = (
        db.query(ReviewItem)
        .filter(
            ReviewItem.user_id == user.id,
            ReviewItem.state != "mastered",
            ReviewItem.next_review_at.isnot(None),
            ReviewItem.next_review_at > now,
        )
        .order_by(ReviewItem.next_review_at.asc())
        .limit(min(limit, 50))
        .all()
    )
    return [_out(db, i) for i in items]


@router.get("/forecast", response_model=ReviewForecastOut)
def review_forecast(
    db: Session = Depends(get_db), user: User = Depends(get_current_user)
):
    """今日待复习 / 明日预计到期，供复习页顶部提示（升级计划 2.3 验收项）。"""
    now = datetime.now(timezone.utc)
    day_start = _day_start()
    tomorrow_start = day_start + timedelta(days=1)
    day_after = day_start + timedelta(days=2)
    active = db.query(ReviewItem).filter(
        ReviewItem.user_id == user.id, ReviewItem.state != "mastered"
    )
    due_today = active.filter(
        (ReviewItem.next_review_at.is_(None)) | (ReviewItem.next_review_at <= now)
    ).count()
    due_tomorrow = active.filter(
        ReviewItem.next_review_at >= tomorrow_start,
        ReviewItem.next_review_at < day_after,
    ).count()
    return ReviewForecastOut(
        due_today=due_today,
        due_tomorrow=due_tomorrow,
        total_active=active.count(),
    )


@router.post("/{item_pk}/done", response_model=ReviewItemOut)
def review_done(
    item_pk: int,
    body: ReviewDoneIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    item = db.get(ReviewItem, item_pk)
    if item is None or item.user_id != user.id:
        raise HTTPException(404, "Review item not found")

    # FSRS 接管调度：手动四档评级直接喂给算法，间隔由稳定度与难度决定
    apply_rating(item, QUALITY_RATING[body.quality], datetime.now(timezone.utc))



    bump_daily_stats(db, user.id, reviews_done=1)
    if reviews_due(db, user.id) == 0:
        mark_review_cleared(db, user.id)
    db.commit()
    db.refresh(item)
    return _out(db, item)


@router.post("/remove", status_code=204)
def remove_review_item(
    body: ReviewRemoveIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)
):
    if body.item_type not in ("sentence", "vocabulary", "phrase", "pattern"):
        raise HTTPException(422, "Invalid item_type")
    db.query(ReviewItem).filter_by(
        user_id=user.id, item_type=body.item_type, item_id=body.item_id
    ).delete()
    db.commit()
