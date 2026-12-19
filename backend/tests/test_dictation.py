"""升级计划 2.4 听写自动批改：错句自动排队、从严评级、每课正确率统计。"""

import pytest

from app.services.srs import rating_from_score

PASS_MARK = 1.0


def _member(client, name):
    res = client.post("/api/v1/auth/register", json={"username": name, "password": "secret123"})
    assert res.status_code == 201, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


@pytest.fixture(scope="module")
def pair(pool):
    """Two sentences that live in the same lesson."""
    by_lesson: dict[int, list[int]] = {}
    for sid, lid in pool:
        by_lesson.setdefault(lid, []).append(sid)
    for lid, sids in by_lesson.items():
        if len(sids) >= 2:
            return lid, sids[:2]
    pytest.skip("test import has no lesson with two sentences")


def _dictate(client, headers, sentence_id, lesson_id, score):
    res = client.post(
        "/api/v1/progress/sentence",
        headers=headers,
        json={
            "sentence_id": sentence_id,
            "lesson_id": lesson_id,
            "activity": "dictation",
            "duration_ms": 9000,
            "score": score,
        },
    )
    assert res.status_code == 204, res.text


def _cards(client, headers):
    queue = client.get("/api/v1/review/queue", headers=headers).json()
    upcoming = client.get("/api/v1/review/upcoming", headers=headers).json()
    return queue + upcoming


def test_dictation_grade_drops_one_step_vs_shadowing():
    assert rating_from_score(95) is not rating_from_score(95, strict=True)
    for score in (95, 80, 65, 40):
        strict = rating_from_score(score, strict=True)
        lenient = rating_from_score(score)
        assert int(strict) <= int(lenient)


def test_misspelled_sentence_joins_review_queue(client, pool):
    h = _member(client, "dict_user1")
    sid, lid = pool[0]
    assert _cards(client, h) == []

    _dictate(client, h, sid, lid, 0.55)

    cards = _cards(client, h)
    assert [c["item_type"] for c in cards] == ["sentence"]
    # 55 分在听写口径下落到 Again：间隔被压到最短，且记一次 lapse
    assert cards[0]["last_grade"] == "again"
    assert cards[0]["lapses"] == 1
    assert cards[0]["stability"] > 0


def test_perfect_dictation_does_not_queue(client, pool):
    h = _member(client, "dict_user2")
    sid, lid = pool[0]

    _dictate(client, h, sid, lid, PASS_MARK)

    assert _cards(client, h) == []
    summary = client.get("/api/v1/statistics/summary", headers=h).json()
    assert summary["reviews_due"] == 0


def test_second_attempt_same_day_keeps_first_grade(client, pool):
    h = _member(client, "dict_user3")
    sid, lid = pool[0]

    _dictate(client, h, sid, lid, 0.55)
    first = _cards(client, h)[0]
    _dictate(client, h, sid, lid, 0.95)

    again = next(c for c in _cards(client, h) if c["item_id"] == sid)
    assert again["id"] == first["id"]
    assert again["last_grade"] == first["last_grade"]
    assert again["review_count"] == first["review_count"]


def test_dictation_accuracy_groups_by_lesson(client, pair):
    h = _member(client, "dict_user4")
    lid, sids = pair

    _dictate(client, h, sids[0], lid, 0.8)
    _dictate(client, h, sids[1], lid, 0.6)
    # 一句取最好的一次：重写得更差也不该拉低本课正确率
    _dictate(client, h, sids[1], lid, 0.2)

    rows = client.get("/api/v1/statistics/dictation-by-lesson", headers=h).json()
    row = next(r for r in rows if r["lesson_id"] == lid)
    assert row["sentences_practiced"] == 2
    assert row["sentences_total"] >= 2
    assert row["accuracy"] == pytest.approx(70.0, abs=0.1)
    assert row["lesson_title"]
