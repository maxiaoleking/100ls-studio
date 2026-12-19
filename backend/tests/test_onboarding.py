"""1.5 新手引导：三步推荐 + 采样题 + 提前复习入口。"""

import pytest

from app.services.onboarding import levels_with_content, score_shift


def _first_content_level_id(client, auth):
    for level in client.get("/api/v1/levels", headers=auth).json():
        if any(c["sentence_count"] > 0 for c in level["courses"]):
            return level["id"]
    pytest.skip("no imported content in test fixture")


def test_score_shift_bands():
    assert score_shift(None) == 0
    assert score_shift(92) == 1
    assert score_shift(70) == 0
    assert score_shift(40) == -1


def test_start_returns_three_samples(client, auth):
    res = client.get("/api/v1/onboarding/start?goal=daily_conversation", headers=auth)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["level_id"] == _first_content_level_id(client, auth)
    assert 1 <= len(body["samples"]) <= 3
    for s in body["samples"]:
        assert s["text_en"].strip()
        assert s["end_ms"] > s["start_ms"]
        assert s["lesson_id"]


@pytest.mark.parametrize("goal", ["media_shadowing", "exam"])
def test_start_accepts_every_goal(client, auth, goal):
    assert client.get(f"/api/v1/onboarding/start?goal={goal}", headers=auth).status_code == 200


def test_start_rejects_unknown_goal(client, auth):
    assert client.get("/api/v1/onboarding/start?goal=yolo", headers=auth).status_code == 422
    assert client.get("/api/v1/onboarding/start", headers=auth).status_code == 422


def test_start_requires_auth(client):
    assert client.get("/api/v1/onboarding/start?goal=exam").status_code == 401


def test_finish_records_goal_and_unlocks_second_login(client):
    res = client.post(
        "/api/v1/auth/register", json={"username": "onb-user", "password": "secret123"}
    )
    headers = {"Authorization": f"Bearer {res.json()['access_token']}"}
    assert headers and res.json()["user"]["onboarded_at"] is None

    done = client.post(
        "/api/v1/onboarding/finish",
        headers=headers,
        json={"goal": "media_shadowing", "avg_score": 88},
    )
    assert done.status_code == 200, done.text
    body = done.json()
    assert body["level_id"] and body["lesson_id"]
    assert body["level_name"].startswith("Level")

    again = client.post(
        "/api/v1/auth/login", json={"username": "onb-user", "password": "secret123"}
    )
    user = again.json()["user"]
    assert user["goal"] == "media_shadowing"
    assert user["onboarded_at"]

    # 引导只需走一次，但重复提交不应报错（用户可在设置里改目标）
    assert client.post(
        "/api/v1/onboarding/finish", headers=headers, json={"goal": "exam"}
    ).status_code == 200


def test_finish_rejects_unstudyable_level(client, auth):
    from app.db import SessionLocal
    from app.models import Level

    db = SessionLocal()
    try:
        empty = [
            l.id
            for l in db.query(Level).all()
            if l.id not in {x.id for x in levels_with_content(db)}
        ]
    finally:
        db.close()
    if not empty:
        pytest.skip("every seeded level has content")
    res = client.post(
        "/api/v1/onboarding/finish",
        headers=auth,
        json={"goal": "daily_conversation", "level_id": empty[0]},
    )
    assert res.status_code == 422
    assert "Level" in res.json()["detail"]


def test_finish_level_override_wins_over_sample_score(client, auth):
    """采样分再高也不能覆盖用户手动选择的起始 Level。"""
    start = client.get("/api/v1/onboarding/start?goal=exam", headers=auth).json()
    res = client.post(
        "/api/v1/onboarding/finish",
        headers=auth,
        json={"goal": "daily_conversation", "avg_score": 100, "level_id": start["level_id"]},
    )
    assert res.status_code == 200
    assert res.json()["level_id"] == start["level_id"]


def test_upcoming_queue_after_review(client, auth):
    """复习完成后卡片退出今日队列、进入提前复习列表。"""
    added = client.post(
        "/api/v1/review/add",
        headers=auth,
        json={"item_type": "vocabulary", "item_id": _own_vocab(client, auth)},
    )
    assert added.status_code == 200, added.text
    pk = added.json()["id"]

    assert any(i["id"] == pk for i in client.get("/api/v1/review/queue", headers=auth).json())
    assert pk not in [i["id"] for i in client.get("/api/v1/review/upcoming", headers=auth).json()]

    done = client.post(f"/api/v1/review/{pk}/done", headers=auth, json={"quality": "good"})
    assert done.status_code == 200

    assert pk not in [i["id"] for i in client.get("/api/v1/review/queue", headers=auth).json()]
    upcoming = client.get("/api/v1/review/upcoming", headers=auth).json()
    mine = [i for i in upcoming if i["id"] == pk]
    assert len(mine) == 1
    assert mine[0]["next_review_at"]


def _own_vocab(client, auth) -> int:
    res = client.post("/api/v1/knowledge/vocabulary", headers=auth, json={"word": "onboarding-probe"})
    body = res.json()
    return body["id"] if res.status_code == 201 else _existing_id(client, auth, "onboarding-probe")


def _existing_id(client, auth, word: str) -> int:
    items = client.get("/api/v1/knowledge/vocabulary", headers=auth).json()
    return next(i["id"] for i in items if i["word"] == word)
