"""Open registration and per-user isolation."""

import pytest


def register(client, username, password="secret123"):
    return client.post("/api/v1/auth/register", json={"username": username, "password": password})


def headers(token):
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture(scope="module")
def member(client):
    res = register(client, "mia")
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["user"]["username"] == "mia"
    assert body["user"]["role"] == "learner"

    again = client.post("/api/v1/auth/login", json={"username": "mia", "password": "secret123"})
    assert again.status_code == 200
    return headers(again.json()["access_token"])


def test_registration_is_open_but_checked(client):
    assert register(client, "gina").status_code == 201
    assert register(client, "gina").status_code == 409

    assert register(client, "henry", "123").status_code == 422
    assert register(client, "!!!" * 3).status_code == 422
    assert register(client, " ").status_code == 422


def test_display_name_defaults_to_username(client):
    res = register(client, "gina2", "secret123")
    assert res.json()["user"]["display_name"] == "gina2"


def test_knowledge_is_isolated_per_user(client, member):
    created = client.post(
        "/api/v1/knowledge/vocabulary",
        headers=member,
        json={"word": "apple", "meaning_zh": "苹果"},
    )
    assert created.status_code == 201, created.text

    other = register(client, "dave", "secret123")
    other_h = headers(other.json()["access_token"])
    counts = client.get("/api/v1/knowledge/counts", headers=other_h).json()
    assert counts["vocabulary"] == 0

    mine = client.get("/api/v1/knowledge/counts", headers=member).json()
    assert mine["vocabulary"] >= 1
    listed = client.get("/api/v1/knowledge/vocabulary", headers=other_h).json()
    assert [v["word"] for v in listed] == []


def _any_sentence(client, auth):
    for level in client.get("/api/v1/levels", headers=auth).json():
        for course in level["courses"]:
            detail = client.get(f"/api/v1/courses/{course['id']}", headers=auth).json()
            for lesson in detail["lessons"]:
                if lesson["sentence_count"]:
                    full = client.get(f"/api/v1/lessons/{lesson['id']}", headers=auth).json()
                    return full["sentences"][0]["id"], lesson["id"]
    pytest.skip("no imported lesson with sentences yet")


def test_dictation_activity_is_recorded(client, member, auth):
    sentence_id, lesson_id = _any_sentence(client, auth)

    res = client.post(
        "/api/v1/progress/sentence",
        headers=member,
        json={
            "sentence_id": sentence_id,
            "lesson_id": lesson_id,
            "activity": "dictation",
            "duration_ms": 12000,
            "score": 0.75,
        },
    )
    assert res.status_code == 204

    lesson = client.get(f"/api/v1/lessons/{lesson_id}", headers=member).json()
    row = next(p for p in lesson["sentence_progress"] if p["sentence_id"] == sentence_id)
    assert row["dictation_count"] == 1

    summary = client.get("/api/v1/statistics/summary", headers=member).json()
    assert summary["dictation_sessions"] == 1
    assert summary["dictation_avg_score"] == 75.0
    assert summary["vocabulary_count"] >= 1

    # a second, worse attempt keeps the best score
    client.post(
        "/api/v1/progress/sentence",
        headers=member,
        json={"sentence_id": sentence_id, "activity": "dictation", "duration_ms": 5000, "score": 0.4},
    )
    summary2 = client.get("/api/v1/statistics/summary", headers=member).json()
    assert summary2["dictation_sessions"] == 2
    assert summary2["dictation_avg_score"] == pytest.approx(57.5, abs=0.1)
    row2 = next(
        p
        for p in client.get(f"/api/v1/lessons/{lesson_id}", headers=member).json()["sentence_progress"]
        if p["sentence_id"] == sentence_id
    )
    assert row2["dictation_count"] == 2
    assert row2["dictation_score"] == 0.75
