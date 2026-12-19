"""P0 retention layer: score persistence, pass gate, XP, daily tasks, streak freeze cards."""

from datetime import datetime, timedelta, timezone

import pytest

from app.db import SessionLocal
from app.models import LearningStatistics, User
from app.services.gamify import DICTATION_XP, SHADOW_XP, award_xp

PASS_BODY = {
    "total": 85,
    "coverage": 0.9,
    "timing": 0.8,
    "pause": 0.85,
    "pron": 0.8,
    "rate_ratio": 1.02,
    "ref_duration_ms": 3000,
    "user_duration_ms": 3100,
    "issues": [{"kind": "rush", "startMs": 200, "endMs": 600, "text": "there"}],
}


def _member(client, name):
    res = client.post("/api/v1/auth/register", json={"username": name, "password": "secret123"})
    assert res.status_code == 201, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def _sentence(n):
    def get(pool):
        return pool[n % len(pool)]

    return get


def _row(lesson_json, sentence_id):
    return next(p for p in lesson_json["sentence_progress"] if p["sentence_id"] == sentence_id)


def _seed_days(user_id: int, offsets: list[int]):
    db = SessionLocal()
    try:
        today = datetime.now(timezone.utc).date()
        for off in offsets:
            day = today - timedelta(days=off)
            if db.query(LearningStatistics).filter_by(user_id=user_id, day=day).one_or_none() is None:
                db.add(LearningStatistics(user_id=user_id, day=day, seconds_listening=60))
        db.commit()
    finally:
        db.close()


def _uid(username: str) -> int:
    db = SessionLocal()
    try:
        return db.query(User.id).filter_by(username=username).one().id
    finally:
        db.close()


def test_shadowing_score_is_persisted_and_passes(client, auth, pool):
    h = _member(client, "gam_user1")
    sid, lid = _sentence(0)(pool)

    res = client.post(
        "/api/v1/progress/shadowing-score",
        headers=h,
        json={"sentence_id": sid, "lesson_id": lid, **PASS_BODY},
    )
    assert res.status_code == 201, res.text
    out = res.json()
    assert out["passed"] is True
    assert out["engine"] == "offline_dtw"
    assert out["total"] == 85

    recent = client.get(f"/api/v1/progress/shadowing-scores?sentence_id={sid}", headers=h).json()
    assert [r["id"] for r in recent] == [out["id"]]

    row = _row(client.get(f"/api/v1/lessons/{lid}", headers=h).json(), sid)
    assert row["shadow_count"] == 1
    assert row["shadow_score"] == 85
    assert row["passed"] is True

    summary = client.get("/api/v1/statistics/summary", headers=h).json()
    assert summary["shadowing_sessions"] == 1
    assert summary["sentences_passed"] == 1
    assert summary["seconds_shadowing"] == 3  # ref_duration_ms of the one attempt
    # 过关即入卡，但 FSRS 按 85 分（Good）把它排到之后，不再今天就到期
    assert summary["reviews_due"] == 0
    upcoming = client.get("/api/v1/review/upcoming", headers=h).json()
    assert [u["item_type"] for u in upcoming] == ["sentence"]
    assert upcoming[0]["stability"] > 0


def test_score_below_threshold_does_not_pass(client, pool):
    h = _member(client, "gam_user2")
    sid, lid = _sentence(1)(pool)

    res = client.post(
        "/api/v1/progress/shadowing-score", headers=h,
        json={"sentence_id": sid, "lesson_id": lid, **{**PASS_BODY, "total": 69}},
    )
    assert res.json()["passed"] is False
    assert client.get("/api/v1/statistics/summary", headers=h).json()["sentences_passed"] == 0

    # ...and a later better attempt passes, keeping the best score
    again = client.post(
        "/api/v1/progress/shadowing-score", headers=h,
        json={"sentence_id": sid, "lesson_id": lid, **{**PASS_BODY, "total": 72}},
    )
    assert again.json()["passed"] is True
    row = _row(client.get(f"/api/v1/lessons/{lid}", headers=h).json(), sid)
    assert row["shadow_count"] == 2
    assert row["shadow_score"] == 72
    assert row["passed"] is True


def test_replaying_a_passed_sentence_does_not_farm_xp(client, pool):
    h = _member(client, "gam_user3")
    sid, lid = _sentence(2)(pool)

    base = client.get("/api/v1/gamify/today", headers=h).json()["xp_total"]
    body = {"sentence_id": sid, "lesson_id": lid, **PASS_BODY}
    client.post("/api/v1/progress/shadowing-score", headers=h, json=body)
    assert client.get("/api/v1/gamify/today", headers=h).json()["xp_total"] == base + SHADOW_XP

    for _ in range(3):
        client.post("/api/v1/progress/shadowing-score", headers=h, json=body)
    got = client.get("/api/v1/gamify/today", headers=h).json()
    assert got["xp_total"] == base + SHADOW_XP  # XP is per sentence passed, not per attempt
    shadow = next(t for t in got["tasks"] if t["key"] == "shadow_pass")
    assert shadow["progress"] == 1


def test_dictation_pays_xp_once_per_sentence(client, pool):
    h = _member(client, "gam_user4")
    sid, lid = _sentence(3)(pool)
    base = client.get("/api/v1/gamify/today", headers=h).json()["xp_total"]

    def dictate(score):
        client.post(
            "/api/v1/progress/sentence", headers=h,
            json={"sentence_id": sid, "lesson_id": lid, "activity": "dictation",
                  "duration_ms": 9000, "score": score},
        )

    dictate(0.8)
    assert client.get("/api/v1/gamify/today", headers=h).json()["xp_total"] == base + DICTATION_XP
    dictate(0.9)
    assert client.get("/api/v1/gamify/today", headers=h).json()["xp_total"] == base + DICTATION_XP


def test_skip_marks_studied_without_passing(client, pool):
    h = _member(client, "gam_user5")
    sid, lid = _sentence(0)(pool)

    assert client.post("/api/v1/progress/skip", headers=h,
                       json={"sentence_id": sid, "lesson_id": lid}).status_code == 204

    assert _row(client.get(f"/api/v1/lessons/{lid}", headers=h).json(), sid)["passed"] is False
    summary = client.get("/api/v1/statistics/summary", headers=h).json()
    assert summary["sentences_studied"] == 1
    assert summary["sentences_passed"] == 0

    # skipping twice must not double-count the sentence
    client.post("/api/v1/progress/skip", headers=h, json={"sentence_id": sid, "lesson_id": lid})
    assert client.get("/api/v1/statistics/summary", headers=h).json()["sentences_studied"] == 1

    assert client.post("/api/v1/progress/skip", headers=h,
                       json={"sentence_id": 999999}).status_code == 404


def test_daily_tasks_report_targets_and_progress(client, pool):
    h = _member(client, "gam_user6")
    sid, lid = _sentence(1)(pool)

    today = client.get("/api/v1/gamify/today", headers=h).json()
    assert today["pass_threshold"] == 70
    assert [t["key"] for t in today["tasks"]] == ["shadow_pass", "dictation", "review_clear"]
    assert [t["target"] for t in today["tasks"]] == [10, 5, 1]
    assert today["tasks_done"] == 0
    assert all(not t["done"] for t in today["tasks"])

    client.post("/api/v1/progress/shadowing-score", headers=h,
                json={"sentence_id": sid, "lesson_id": lid, **PASS_BODY})
    got = next(t for t in client.get("/api/v1/gamify/today", headers=h).json()["tasks"]
               if t["key"] == "shadow_pass")
    assert (got["progress"], got["done"]) == (1, False)
    assert got["label"] == "跟读过关"


def test_single_missed_day_consumes_one_freeze_card(client):
    h = _member(client, "gam_streak1")
    _seed_days(_uid("gam_streak1"), [2, 3])
    today = datetime.now(timezone.utc).date()

    summary = client.get("/api/v1/statistics/summary", headers=h).json()
    assert summary["streak_days"] == 3  # the run survives through a frozen yesterday
    assert summary["streak_protected_day"] == (today - timedelta(days=1)).isoformat()
    assert summary["streak_freeze_count"] == 0
    assert summary["streak_at_risk"] is True

    # the card is spent once: asking again must not burn another
    again = client.get("/api/v1/statistics/summary", headers=h).json()
    assert (again["streak_freeze_count"], again["streak_days"]) == (0, 3)
    got = client.get("/api/v1/gamify/today", headers=h).json()
    assert (got["streak_freeze_count"], got["streak_days"]) == (0, 3)


def test_two_missed_days_break_the_streak_without_spending_a_card(client):
    h = _member(client, "gam_streak2")
    _seed_days(_uid("gam_streak2"), [3, 4])

    summary = client.get("/api/v1/statistics/summary", headers=h).json()
    assert summary["streak_days"] == 0
    assert summary["streak_freeze_count"] == 1
    assert summary["streak_protected_day"] is None


def test_studying_today_needs_no_card(client):
    h = _member(client, "gam_streak3")
    _seed_days(_uid("gam_streak3"), [0, 1])

    summary = client.get("/api/v1/statistics/summary", headers=h).json()
    assert summary["streak_days"] == 2
    assert summary["streak_freeze_count"] == 1
    assert summary["streak_at_risk"] is False


def test_freeze_redeem_costs_xp_and_caps_at_max(client, pool):
    h = _member(client, "gam_redeem")

    # one card already in hand and no XP: nothing to buy with
    res = client.post("/api/v1/gamify/freeze/redeem", headers=h)
    assert res.status_code == 409
    assert "XP 不足" in res.json()["detail"]

    db = SessionLocal()
    try:
        award_xp(db, _uid("gam_redeem"), "test_grant", 250)
        db.commit()
    finally:
        db.close()

    res = client.post("/api/v1/gamify/freeze/redeem", headers=h)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["streak_freeze_count"] == 2
    assert body["xp_total"] == 50  # 250 granted - the 200 XP card

    at_max = client.post("/api/v1/gamify/freeze/redeem", headers=h)
    assert at_max.status_code == 409
    assert "上限" in at_max.json()["detail"]


def test_course_and_lesson_progress_count_passed_sentences(client, pool):
    h = _member(client, "gam_gate")
    sid, lid = _sentence(0)(pool)

    def course_brief():
        for lv in client.get("/api/v1/levels", headers=h).json():
            for c in lv["courses"]:
                detail = client.get(f"/api/v1/courses/{c['id']}", headers=h).json()
                if any(l["id"] == lid for l in detail["lessons"]):
                    return c, next(l for l in detail["lessons"] if l["id"] == lid)
        pytest.fail("lesson not visible in the level tree")

    course, lesson = course_brief()
    assert (lesson["passed_count"], course["passed_count"]) == (0, 0)
    assert lesson["sentence_count"] >= 1
    assert course["sentence_count"] >= 1

    client.post("/api/v1/progress/shadowing-score", headers=h,
                json={"sentence_id": sid, "lesson_id": lid, **PASS_BODY})

    course, lesson = course_brief()
    assert (lesson["passed_count"], course["passed_count"]) == (1, 1)
