"""四维能力仪表盘（升级计划 2.6）：每个维度的取数口径与无数据时的引导。"""

from datetime import datetime, timedelta, timezone

from app.db import SessionLocal
from app.models import LearningStatistics, PronunciationScore, User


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


def _abilities(client, headers):
    res = client.get("/api/v1/statistics/abilities", headers=headers)
    assert res.status_code == 200, res.text
    body = res.json()
    return {d["key"]: d for d in body["dimensions"]}, body


def _shadow(client, headers, sentence_id, lesson_id, total, rate_ratio, issues=()):
    res = client.post(
        "/api/v1/progress/shadowing-score",
        headers=headers,
        json={
            "sentence_id": sentence_id,
            "lesson_id": lesson_id,
            "total": total,
            "coverage": 0.9,
            "timing": 0.8,
            "pause": 0.85,
            "pron": 0.8,
            "rate_ratio": rate_ratio,
            "ref_duration_ms": 3000,
            "user_duration_ms": 3000,
            "issues": list(issues),
        },
    )
    assert res.status_code == 201, res.text
    return res.json()["id"]


def _backdate(ids, days_ago):
    db = SessionLocal()
    try:
        db.query(PronunciationScore).filter(PronunciationScore.id.in_(ids)).update(
            {
                PronunciationScore.created_at: datetime.now(timezone.utc)
                - timedelta(days=days_ago)
            },
            synchronize_session=False,
        )
        db.commit()
    finally:
        db.close()


def test_every_dimension_asks_for_practice_before_any_data(client, pool):
    h = _member(client, "abil_empty")
    dims, body = _abilities(client, h)
    assert set(dims) == {"pronunciation", "fluency", "vocabulary", "consistency"}
    for dim in dims.values():
        # 无数据显示引导而非 0 分
        assert dim["score"] is None
        assert dim["sample"] == 0
        assert dim["hint"]
    assert body["weak_spots"] == []
    assert body["most_improved"] is None


def test_pronunciation_and_fluency_come_from_the_last_seven_days(client, pool):
    h = _member(client, "abil_user1")
    (s1, l1), (s2, l2) = pool[0], pool[1]
    _shadow(client, h, s1, l1, 80, 1.02, [{"kind": "rush", "startMs": 1, "endMs": 2, "text": "x"}])
    _shadow(
        client,
        h,
        s2,
        l2,
        60,
        1.60,
        [
            {"kind": "lag", "startMs": 1, "endMs": 2, "text": "x"},
            {"kind": "pron", "startMs": 3, "endMs": 4, "text": "x"},
        ],
    )
    dims, body = _abilities(client, h)

    assert dims["pronunciation"]["score"] == 70.0
    assert dims["pronunciation"]["sample"] == 2
    # 只有第一次的语速落在 0.85-1.15 达标带内
    assert dims["fluency"]["score"] == 50.0
    assert dims["fluency"]["detail"] == "近 7 天 1/2 次语速跟得上原音"

    kinds = {(w["kind"], w["count"], w["label"]): w for w in body["weak_spots"]}
    assert ("rush", 1, "抢读") in kinds
    assert ("lag", 1, "拖拍") in kinds
    assert ("pron", 1, "发音偏差") in kinds
    assert kinds[("rush", 1, "抢读")]["sentence_id"] == s1
    assert kinds[("lag", 1, "拖拍")]["lesson_id"] == l2


def test_attempts_older_than_a_week_leave_the_window(client, pool):
    h = _member(client, "abil_user2")
    sid, lid = pool[0]
    old = _shadow(client, h, sid, lid, 55, 1.0)
    fresh = _shadow(client, h, sid, lid, 95, 1.0)
    _backdate([old], 10)

    dims, _ = _abilities(client, h)
    assert dims["pronunciation"]["sample"] == 1
    assert dims["pronunciation"]["score"] == 95.0
    assert dims["fluency"]["score"] == 100.0
    assert fresh > old


def test_vocabulary_mastery_is_the_share_graded_good_or_easy(client, pool):
    h = _member(client, "abil_user5")
    for word in ("abandon", "brave", "curious"):
        v = client.post(
            "/api/v1/knowledge/vocabulary", headers=h, json={"word": word, "meaning_zh": "词"}
        ).json()
        item = client.post(
            "/api/v1/review/add", headers=h, json={"item_type": "vocabulary", "item_id": v["id"]}
        ).json()
        quality = {"abandon": "good", "brave": "easy", "curious": "again"}[word]
        assert client.post(
            f"/api/v1/review/{item['id']}/done", headers=h, json={"quality": quality}
        ).status_code == 200

    dims, _ = _abilities(client, h)
    assert dims["vocabulary"]["sample"] == 3
    assert dims["vocabulary"]["score"] == 66.7
    assert "2 张评级 ≥ Good" in dims["vocabulary"]["detail"]


def test_consistency_counts_learning_days_in_the_last_thirty(client, pool):
    h = _member(client, "abil_user3")
    sid, lid = pool[0]
    _shadow(client, h, sid, lid, 70, 1.0)  # 今天

    uid = _uid("abil_user3")
    db = SessionLocal()
    try:
        today = datetime.now(timezone.utc).date()
        for offset in (1, 2, 5, 40):
            day = today - timedelta(days=offset)
            if db.query(LearningStatistics).filter_by(user_id=uid, day=day).first() is None:
                db.add(LearningStatistics(user_id=uid, day=day, seconds_listening=60))
        db.commit()
    finally:
        db.close()

    dims, _ = _abilities(client, h)
    # 今天 + 3 个窗口内的历史日，第 40 天不计
    assert dims["consistency"]["sample"] == 4
    assert dims["consistency"]["score"] == round(100.0 * 4 / 30, 1)


def test_most_improved_picks_the_biggest_gain_this_week(client, pool):
    h = _member(client, "abil_user4")
    (s1, l1), (s2, l2) = pool[0], pool[1]
    _shadow(client, h, s1, l1, 40, 0.7)
    _shadow(client, h, s1, l1, 90, 1.0)
    _shadow(client, h, s2, l2, 70, 1.0)
    _shadow(client, h, s2, l2, 80, 1.0)
    _shadow(client, h, s2, l2, 60, 1.0)  # 最后一次回落，首末差为负

    _, body = _abilities(client, h)
    best = body["most_improved"]
    assert best["sentence_id"] == s1
    assert best["first_score"] == 40
    assert best["last_score"] == 90
    assert best["delta"] == 50
    assert best["attempts"] == 2
    assert best["text_en"]
