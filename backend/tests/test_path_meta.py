"""升级计划 5.2：路径页封面/预计时长与今日页「续学第 N 句」的后端契约。"""
import pytest

from app.db import SessionLocal
from app.models import Media, Sentence
from conftest import FFMPEG

pytestmark = pytest.mark.skipif(FFMPEG is None, reason="ffmpeg not installed")


def _courses_with_cover(client, auth):
    for lv in client.get("/api/v1/levels", headers=auth).json():
        for c in lv["courses"]:
            if c.get("cover_lesson_id"):
                yield c


def test_course_cover_and_duration(client, auth, pool):
    courses = list(_courses_with_cover(client, auth))
    assert courses, "有视频的课时应在 /levels 上带出 cover_lesson_id"

    paired = 0
    db = SessionLocal()
    try:
        for course in courses:
            detail = client.get(f"/api/v1/courses/{course['id']}", headers=auth).json()
            lesson_ids = [l["id"] for l in detail["lessons"]]
            media = db.query(Media).filter(Media.lesson_id.in_(lesson_ids)).all()
            per_lesson: dict[int, int] = {}
            naive = 0
            for m in media:
                naive += m.duration_ms or 0
                per_lesson[m.lesson_id] = max(per_lesson.get(m.lesson_id, 0), m.duration_ms or 0)
            dedup = sum(per_lesson.values())

            assert course["duration_ms"] == dedup
            assert course["cover_lesson_id"] in {m.lesson_id for m in media if m.kind == "video"}
            if len(media) > len(per_lesson):
                # 同一课时音画成对：直接 sum 会翻倍，去重后的时长必须严格小于朴素求和
                paired += 1
                assert naive > dedup
    finally:
        db.close()
    assert paired, "素材里应有音画配对的课时，否则这条口径没被覆盖"


def test_lesson_cover_frame(client, auth, pool):
    course = next(_courses_with_cover(client, auth), None)
    lid = course["cover_lesson_id"]

    res = client.get(f"/api/v1/lessons/{lid}/cover", headers=auth)
    assert res.status_code == 200, res.text
    assert res.headers["content-type"].startswith("image/jpeg")
    assert res.content[:2] == b"\xff\xd8"

    # 学习者上次停下的位置优先于默认取帧点
    assert client.get(f"/api/v1/lessons/{lid}/cover?pos_ms=3000", headers=auth).status_code == 200
    # 超出片长的位置被夹到最后一帧，不该 500
    assert client.get(f"/api/v1/lessons/{lid}/cover?pos_ms=99999999", headers=auth).status_code == 200

    assert client.get("/api/v1/lessons/999999/cover", headers=auth).status_code == 404
    assert client.get(f"/api/v1/lessons/{lid}/cover").status_code == 401


def test_summary_resume_sentence(client, auth, pool):
    sid, lid = pool[0]
    db = SessionLocal()
    try:
        starts = sorted(s.start_ms for s in db.query(Sentence).filter_by(lesson_id=lid).all())
    finally:
        db.close()
    assert len(starts) >= 2

    client.post(
        "/api/v1/progress/sentence",
        headers=auth,
        json={"sentence_id": sid, "lesson_id": lid, "activity": "listening", "duration_ms": 2000},
    )

    for pos in (0, starts[-1] + 500):
        client.post("/api/v1/progress/lesson", headers=auth, json={"lesson_id": lid, "position_ms": pos})
        s = client.get("/api/v1/statistics/summary", headers=auth).json()
        assert s["current_lesson_id"] == lid
        assert s["resume_position_ms"] == pos
        assert s["resume_sentence_total"] == len(starts)
        expected = sum(1 for st in starts if st <= pos) + 1
        assert s["resume_sentence_num"] == min(expected, len(starts))
