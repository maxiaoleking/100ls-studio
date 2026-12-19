"""成就徽章（升级计划 4.2）：规则表口径、达成即时点亮、徽章不随指标回落收回。"""

from datetime import datetime, timedelta, timezone

from app.db import SessionLocal
from app.models import LearningStatistics, PronunciationScore, ReviewItem, User


def _member(client, name):
    res = client.post("/api/v1/auth/register", json={"username": name, "password": "secret123"})
    assert res.status_code == 201, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def _uid(username):
    db = SessionLocal()
    try:
        return db.query(User.id).filter_by(username=username).one().id
    finally:
        db.close()


def _badges(client, headers):
    res = client.get("/api/v1/badges", headers=headers)
    assert res.status_code == 200, res.text
    body = res.json()
    return {b["key"]: b for b in (badge for g in body["groups"] for badge in g["badges"])}, body


def _check_in_days(headers_user_id, offsets):
    db = SessionLocal()
    try:
        today = datetime.now(timezone.utc).date()
        for offset in offsets:
            day = today - timedelta(days=offset)
            if db.query(LearningStatistics).filter_by(user_id=headers_user_id, day=day).first() is None:
                db.add(LearningStatistics(user_id=headers_user_id, day=day, seconds_listening=60))
        db.commit()
    finally:
        db.close()


def _shadow(client, headers, sentence_id, lesson_id, total):
    res = client.post(
        "/api/v1/progress/shadowing-score",
        headers=headers,
        json={
            "sentence_id": sentence_id,
            "lesson_id": lesson_id,
            "total": total,
            "coverage": 0.9,
            "timing": 0.85,
            "pause": 0.85,
            "pron": 0.85,
            "rate_ratio": 1.0,
            "ref_duration_ms": 3000,
            "user_duration_ms": 3000,
            "issues": [],
        },
    )
    assert res.status_code == 201, res.text


def test_a_fresh_account_sees_the_whole_rule_table_unearned(client):
    h = _member(client, "badge_empty")
    wall, body = _badges(client, h)
    assert [g["key"] for g in body["groups"]] == ["consistency", "ability", "challenge"]
    assert [len(g["badges"]) for g in body["groups"]] == [3, 2, 2]
    assert body["total_count"] == 7
    assert body["earned_count"] == 0
    assert body["newly_unlocked"] == []
    for badge in wall.values():
        assert badge["earned"] is False
        assert badge["earned_at"] is None
        assert badge["detail"]


def test_check_in_badges_unlock_once_and_stay_unlocked(client, pool):
    h = _member(client, "badge_days")
    uid = _uid("badge_days")
    _check_in_days(uid, range(0, 7))

    wall, body = _badges(client, h)
    assert wall["days_7"]["value"] == 7 and wall["days_7"]["target"] == 7
    assert wall["days_7"]["earned"] is True
    assert [b["key"] for b in body["newly_unlocked"]] == ["days_7"]
    # 再问一次不会重复报新徽章
    _, body = _badges(client, h)
    assert body["newly_unlocked"] == []

    _check_in_days(uid, range(7, 30))
    wall, body = _badges(client, h)
    assert wall["days_30"]["earned"] is True
    assert wall["days_100"]["value"] == 30 and wall["days_100"]["earned"] is False
    assert [b["key"] for b in body["newly_unlocked"]] == ["days_30"]
    assert wall["days_7"]["earned_at"]  # 第一次点亮的时刻不会被后一次覆盖


def test_pronunciation_badge_needs_average_and_enough_samples(client, pool):
    sid, lid = pool[0]

    lucky = _member(client, "badge_lucky")
    for _ in range(3):
        _shadow(client, lucky, sid, lid, 95)
    wall, _ = _badges(client, lucky)
    assert wall["pron_85"]["value"] == 95.0
    assert wall["pron_85"]["earned"] is False  # 样本不够，均分再高也不点亮

    steady = _member(client, "badge_steady")
    for i in range(12):
        _shadow(client, steady, sid, lid, 90 if i % 2 else 80)
    wall, body = _badges(client, steady)
    assert wall["pron_85"]["value"] == 85.0  # 卡在线上算达成
    assert wall["pron_85"]["earned"] is True
    assert "pron_85" in [b["key"] for b in body["newly_unlocked"]]


def test_pass_streak_badge_needs_ten_in_a_row(client, pool):
    sid, lid = pool[0]
    h = _member(client, "badge_streak")
    for _ in range(9):
        _shadow(client, h, sid, lid, 80)
    wall, _ = _badges(client, h)
    assert wall["pass_streak_10"]["value"] == 9
    assert wall["pass_streak_10"]["earned"] is False

    _shadow(client, h, sid, lid, 40)  # 不及格：历史最长连不会因此变短，但也不会继续涨
    wall, body = _badges(client, h)
    assert wall["pass_streak_10"]["value"] == 9
    assert wall["pass_streak_10"]["earned"] is False

    for _ in range(10):
        _shadow(client, h, sid, lid, 80)
    wall, body = _badges(client, h)
    assert wall["pass_streak_10"]["earned"] is True
    assert [b["key"] for b in body["newly_unlocked"]] == ["pass_streak_10"]


def test_perfect_dictation_unlocks_from_the_best_attempt(client, pool):
    sid, lid = pool[0]
    h = _member(client, "badge_dictation")
    res = client.post(
        "/api/v1/progress/sentence",
        headers=h,
        json={"sentence_id": sid, "lesson_id": lid, "activity": "dictation", "duration_ms": 4000, "score": 0.6},
    )
    assert res.status_code == 204
    wall, _ = _badges(client, h)
    assert wall["dictation_perfect"]["earned"] is False

    res = client.post(
        "/api/v1/progress/sentence",
        headers=h,
        json={"sentence_id": sid, "lesson_id": lid, "activity": "dictation", "duration_ms": 4000, "score": 1.0},
    )
    assert res.status_code == 204
    wall, body = _badges(client, h)
    assert wall["dictation_perfect"]["earned"] is True
    assert [b["key"] for b in body["newly_unlocked"]] == ["dictation_perfect"]


def test_vocabulary_badge_counts_cards_graded_good_or_easy(client, pool):
    h = _member(client, "badge_vocab")
    uid = _uid("badge_vocab")
    db = SessionLocal()
    try:
        # 499 张 Good + 1 张 Again：只有前者进分子
        for i in range(500):
            db.add(
                ReviewItem(
                    user_id=uid,
                    item_type="vocabulary",
                    item_id=i + 1,
                    last_grade="good" if i < 499 else "again",
                )
            )
        db.commit()
    finally:
        db.close()

    wall, body = _badges(client, h)
    assert wall["vocab_500"]["value"] == 499
    assert wall["vocab_500"]["earned"] is False

    db = SessionLocal()
    try:
        db.query(ReviewItem).filter_by(user_id=uid, last_grade="again").update(
            {ReviewItem.last_grade: "easy"}, synchronize_session=False
        )
        db.commit()
    finally:
        db.close()

    wall, body = _badges(client, h)
    assert wall["vocab_500"]["value"] == 500
    assert [b["key"] for b in body["newly_unlocked"]] == ["vocab_500"]


def test_badges_are_scoped_to_the_signed_in_user(client, pool):
    h = _member(client, "badge_owner_a")
    _shadow(client, h, pool[0][0], pool[0][1], 80)
    for _ in range(9):
        _shadow(client, h, pool[0][0], pool[0][1], 80)
    _, owner = _badges(client, h)
    assert owner["earned_count"] == 1

    other = _member(client, "badge_owner_b")
    wall, body = _badges(client, other)
    assert body["earned_count"] == 0
    assert wall["pass_streak_10"]["value"] == 0
    assert wall["days_7"]["value"] == 0


def test_badge_rows_are_exported_and_not_anyone_elses(client, pool):
    h = _member(client, "badge_export")
    _shadow(client, h, pool[0][0], pool[0][1], 95)
    _shadow(client, h, pool[0][0], pool[0][1], 95)
    _check_in_days(_uid("badge_export"), range(0, 7))
    _badges(client, h)  # 同步落库

    res = client.get("/api/v1/export/data", headers=h)
    assert res.status_code == 200
    rows = res.json()["achievement_badges"]
    assert {r["key"] for r in rows} == {"days_7"}
    assert all(r["metric_value"] == 7.0 for r in rows)

    outsider = _member(client, "badge_outsider")
    res = client.get("/api/v1/export/data", headers=outsider)
    assert res.json()["counts"]["achievement_badges"] == 0


def test_attempts_outside_the_pron_window_stop_counting(client, pool):
    sid, lid = pool[0]
    h = _member(client, "badge_window")
    for _ in range(12):
        _shadow(client, h, sid, lid, 95)
    uid = _uid("badge_window")
    db = SessionLocal()
    try:
        db.query(PronunciationScore).filter(PronunciationScore.user_id == uid).update(
            {PronunciationScore.created_at: datetime.now(timezone.utc) - timedelta(days=30)},
            synchronize_session=False,
        )
        db.commit()
    finally:
        db.close()

    wall, _ = _badges(client, h)
    assert wall["pron_85"]["value"] == 0.0
    assert wall["pron_85"]["earned"] is False
