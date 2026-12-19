"""FSRS 调度（升级计划 2.3）：间隔单调拉长、答错回落、分数映射与每日一卡一次。"""

from datetime import datetime, timedelta, timezone

from fsrs import Rating

from app.models import ReviewItem
from app.services.srs import apply_rating, rating_from_score, schedule_score_grade


def _card(item_id: int) -> ReviewItem:
    """未落库的卡片对象：apply_rating 只读写属性，不需要数据库。"""
    return ReviewItem(
        id=item_id,
        user_id=1,
        item_type="vocabulary",
        item_id=item_id,
        state="new",
        review_count=0,
        mastery_score=0.0,
        lapses=0,
        next_review_at=datetime(2026, 10, 4, 12, 0, tzinfo=timezone.utc),
    )


def _add_card(client, auth, item_id: int) -> dict:
    res = client.post(
        "/api/v1/review/add",
        headers=auth,
        json={"item_type": "vocabulary", "item_id": item_id},
    )
    assert res.status_code == 200, res.text
    return res.json()


def _intervals(ratings: list[Rating]) -> list[float]:
    now = datetime(2026, 10, 4, 12, 0, tzinfo=timezone.utc)
    item = _card(101)
    gaps = []
    for rating in ratings:
        apply_rating(item, rating, now)
        nxt = item.next_review_at
        gaps.append((nxt - now).total_seconds() / 86400)
        now = nxt  # 模拟"到期那天才复习"
    return gaps


def test_rating_from_score_bands():
    assert rating_from_score(92) is Rating.Easy
    assert rating_from_score(90) is Rating.Easy
    assert rating_from_score(85) is Rating.Good
    assert rating_from_score(70) is Rating.Good
    assert rating_from_score(69) is Rating.Hard
    assert rating_from_score(60) is Rating.Hard
    assert rating_from_score(59) is Rating.Again


def test_consecutive_good_intervals_grow_monotonically():
    gaps = _intervals([Rating.Good] * 5)
    assert gaps == sorted(gaps) and len(set(gaps)) == len(gaps), gaps
    assert gaps[0] >= 1 and gaps[-1] > gaps[0] * 3, gaps


def test_lapse_drops_interval_and_stability():
    now = datetime(2026, 10, 4, 12, 0, tzinfo=timezone.utc)
    item = _card(102)
    steady_gap = 0.0
    for _ in range(3):
        apply_rating(item, Rating.Good, now)
        steady_gap = (item.next_review_at - now).total_seconds() / 86400
        now = item.next_review_at
    steady_stability = item.stability

    apply_rating(item, Rating.Again, now)
    lapse_gap = (item.next_review_at - now).total_seconds() / 86400
    assert item.lapses == 1
    assert item.last_grade == "again"
    assert lapse_gap < steady_gap
    assert item.stability < steady_stability


def test_interval_capped_at_max():
    gaps = _intervals([Rating.Easy] * 12)
    assert max(gaps) <= 365


def test_score_grade_appears_once_per_day(client, auth):
    """同一天反复跟读同一句：只认第一次分数，其余不动调度。"""
    from app.db import SessionLocal
    from app.models import ReviewItem

    added = _add_card(client, auth, 901)

    now = datetime(2026, 10, 4, 12, 0, tzinfo=timezone.utc)
    db = SessionLocal()
    try:
        item = db.get(ReviewItem, added["id"])
        assert schedule_score_grade(db, item, 85, now) is True
        db.commit()
        stability = item.stability
        assert stability and stability > 0
        assert schedule_score_grade(db, item, 95, now + timedelta(hours=3)) is False
        assert item.stability == stability
    finally:
        db.close()


def test_forecast_counts_due_and_tomorrow(client, auth):
    due_now = _add_card(client, auth, 902)

    forecast = client.get("/api/v1/review/forecast", headers=auth).json()
    assert forecast["due_today"] >= 1
    assert forecast["total_active"] >= 1

    done = client.post(
        f"/api/v1/review/{due_now['id']}/done", headers=auth, json={"quality": "good"}
    ).json()
    assert done["stability"] > 0
    assert done["next_review_at"] is not None

    after = client.get("/api/v1/review/forecast", headers=auth).json()
    assert after["due_today"] == forecast["due_today"] - 1
    assert len(client.get("/api/v1/review/upcoming", headers=auth).json()) >= 1
