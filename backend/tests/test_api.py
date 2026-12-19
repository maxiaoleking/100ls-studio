import pytest
from sqlalchemy import func

from app.db import SessionLocal
from app.models import Media, Sentence
from conftest import FFMPEG

pytestmark = pytest.mark.skipif(FFMPEG is None, reason="ffmpeg not installed")


def test_login_rejects_bad_password(client):
    res = client.post(
        "/api/v1/auth/login", json={"username": "tester", "password": "wrong"}
    )
    assert res.status_code == 401


def test_unauthenticated_rejected(client):
    assert client.get("/api/v1/levels").status_code == 401


def test_scan_imports_media_and_sentences(client, auth):
    # 其他模块的 pool fixture 也会先扫一次，所以断言落库结果而不是首扫增量
    res = client.post("/api/v1/admin/scan-media", headers=auth)
    assert res.status_code == 200, res.text

    db = SessionLocal()
    try:
        assert db.query(func.count(Media.id)).scalar() >= 2
        assert db.query(func.count(Sentence.id)).scalar() == 2
    finally:
        db.close()

    # idempotent rescan
    res2 = client.post("/api/v1/admin/scan-media", headers=auth)
    data2 = res2.json()
    assert data2["media_new"] == 0
    assert data2["sentences"] == 0


def test_levels_and_course_tree(client, auth):
    levels = client.get("/api/v1/levels", headers=auth).json()
    assert len(levels) == 10
    with_course = [lv for lv in levels if lv["courses"]]
    assert len(with_course) == 1
    course = with_course[0]["courses"][0]
    assert course["lesson_count"] == 1

    detail = client.get(f"/api/v1/courses/{course['id']}", headers=auth).json()
    assert detail["lessons"][0]["sentence_count"] == 2
    assert detail["lessons"][0]["primary_media"]["kind"] == "video"


def test_lesson_detail(client, auth):
    lesson = client.get("/api/v1/lessons/1", headers=auth).json()
    assert lesson["sentences"][0]["text_en"] == "Hello there."
    kinds = {m["kind"] for m in lesson["media"]}
    assert {"video", "audio"} <= kinds
    audio = next(m for m in lesson["media"] if m["kind"] == "audio")
    video = next(m for m in lesson["media"] if m["kind"] == "video")
    assert audio["related_media_id"] == video["id"]
    assert lesson["media"][0]["url"].startswith("/media/")


def test_practice_updates_progress_and_stats(client, auth):
    sid = client.get("/api/v1/lessons/1", headers=auth).json()["sentences"][0]["id"]
    for activity in ("listening", "repeat", "shadowing"):
        res = client.post(
            "/api/v1/progress/sentence",
            headers=auth,
            json={"sentence_id": sid, "activity": activity, "duration_ms": 2000},
        )
        assert res.status_code == 204
    res = client.post(
        "/api/v1/progress/lesson",
        headers=auth,
        json={"lesson_id": 1, "state": "learning", "position_ms": 4000},
    )
    assert res.status_code == 204

    lesson = client.get("/api/v1/lessons/1", headers=auth).json()
    assert lesson["state"] == "learning"
    assert lesson["last_position_ms"] == 4000
    sp = lesson["sentence_progress"][0]
    assert sp["listen_count"] == 1 and sp["repeat_count"] == 1 and sp["shadow_count"] == 1
    assert sp["mastery"] >= 1

    summary = client.get("/api/v1/statistics/summary", headers=auth).json()
    assert summary["sentences_studied"] == 1
    assert summary["shadowing_sessions"] == 1
    assert summary["total_seconds"] == 6

    daily = client.get("/api/v1/statistics/daily?days=7", headers=auth).json()
    assert len(daily) == 1


def test_recording_upload_and_stream(client, auth):
    sid = client.get("/api/v1/lessons/1", headers=auth).json()["sentences"][0]["id"]
    payload = b"fake-webm-bytes" * 100
    res = client.post(
        "/api/v1/recordings",
        headers=auth,
        files={"file": ("rec.webm", payload, "audio/webm")},
        data={"sentence_id": str(sid), "activity": "shadowing", "duration_ms": "2000"},
    )
    assert res.status_code == 200, res.text
    rec = res.json()
    assert rec["size_bytes"] == len(payload)

    stream = client.get(f"/api/v1/recordings/{rec['id']}/stream", headers=auth)
    assert stream.status_code == 200
    assert stream.content == payload

    listing = client.get(f"/api/v1/recordings?sentence_id={sid}", headers=auth).json()
    assert len(listing) == 1

    # non-audio mime rejected
    res = client.post(
        "/api/v1/recordings",
        headers=auth,
        files={"file": ("evil.txt", b"x", "text/plain")},
        data={},
    )
    assert res.status_code == 415


def test_review_flow(client, auth):
    sid = client.get("/api/v1/lessons/1", headers=auth).json()["sentences"][0]["id"]
    item = client.post(
        "/api/v1/review/add", headers=auth, json={"item_type": "sentence", "item_id": sid}
    ).json()
    assert item["state"] == "new"
    assert item["preview"] == "Hello there."

    queue = client.get("/api/v1/review/queue", headers=auth).json()
    assert any(q["id"] == item["id"] for q in queue)

    done = client.post(
        f"/api/v1/review/{item['id']}/done", headers=auth, json={"quality": "good"}
    ).json()
    assert done["review_count"] == 1
    # FSRS：新卡答 Good 直接进入 Review 调度，间隔由稳定度决定而不是固定阶梯
    assert done["state"] == "familiar"
    assert done["next_review_at"] is not None
    assert done["stability"] and done["stability"] > 0


def test_sentence_edit(client, auth):
    sid = client.get("/api/v1/lessons/1", headers=auth).json()["sentences"][0]["id"]
    res = client.patch(
        f"/api/v1/sentences/{sid}",
        headers=auth,
        json={"text_en": "Hello there!", "text_zh": "你好。"},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["text_en"] == "Hello there!"
    assert body["text_zh"] == "你好。"


def test_daily_goal_default_and_update(client, auth):
    summary = client.get("/api/v1/statistics/summary", headers=auth).json()
    assert summary["daily_goal_minutes"] == 20
    assert "today_goal_pct" in summary

    res = client.patch(
        "/api/v1/statistics/goal", headers=auth, json={"daily_goal_minutes": 45}
    )
    assert res.status_code == 200, res.text
    assert res.json()["daily_goal_minutes"] == 45

    # clamped to a sane upper bound
    res2 = client.patch(
        "/api/v1/statistics/goal", headers=auth, json={"daily_goal_minutes": 99999}
    )
    assert res2.json()["daily_goal_minutes"] == 1440

    after = client.get("/api/v1/statistics/summary", headers=auth).json()
    assert after["daily_goal_minutes"] == 1440
