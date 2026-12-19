"""Selection context (sentence_id + timestamp) and the server-cut frame."""

import pytest

from app.models import Sentence
from app.db import SessionLocal


@pytest.fixture(scope="module")
def first_sentence(client, auth):
    assert client.post("/api/v1/admin/scan-media", headers=auth).status_code == 200
    db = SessionLocal()
    try:
        s = db.query(Sentence).order_by(Sentence.id).first()
        if s is None or s.segment is None:
            pytest.skip("no imported sentence available")
        return s.id, s.lesson_id, s.start_ms
    finally:
        db.close()


def test_vocabulary_stores_selection_context(client, auth, first_sentence):
    sid, lesson_id, start_ms = first_sentence
    res = client.post(
        "/api/v1/knowledge/vocabulary",
        headers=auth,
        json={
            "word": "pursuit",
            "meaning_zh": "追求",
            "example": "The pursuit of happiness.",
            "lesson_id": lesson_id,
            "sentence_id": sid,
            "timestamp_sec": start_ms // 1000,
        },
    )
    assert res.status_code == 201, res.text
    v = res.json()
    assert v["sentence_id"] == sid
    assert v["timestamp_sec"] == start_ms // 1000

    listed = client.get("/api/v1/knowledge/vocabulary?q=pursuit", headers=auth).json()
    assert listed[0]["sentence_id"] == sid

    assert client.delete(f"/api/v1/knowledge/vocabulary/{v['id']}", headers=auth).status_code == 204


def test_duplicate_word_says_already_saved(client, auth):
    assert client.post("/api/v1/knowledge/vocabulary", headers=auth, json={"word": "whisper"}).status_code == 201
    again = client.post("/api/v1/knowledge/vocabulary", headers=auth, json={"word": "whisper"})
    assert again.status_code == 409
    assert again.json()["detail"] == "已在生词本"
    assert client.post("/api/v1/knowledge/phrases", headers=auth, json={"text": "as far as"}).status_code == 201
    dup_phrase = client.post("/api/v1/knowledge/phrases", headers=auth, json={"text": "as far as"})
    assert dup_phrase.json()["detail"] == "已在生词本"
    assert client.post("/api/v1/knowledge/patterns", headers=auth, json={"pattern": "not only"}).status_code == 201
    assert client.post("/api/v1/knowledge/patterns", headers=auth, json={"pattern": "not only"}).json()[
        "detail"
    ] == "已在生词本"


def test_frame_needs_context(client, auth, first_sentence):
    sid, lesson_id, _ = first_sentence
    plain = client.post("/api/v1/knowledge/vocabulary", headers=auth, json={"word": "frameless"}).json()
    assert client.get(f"/api/v1/knowledge/vocabulary/{plain['id']}/frame", headers=auth).status_code == 404

    with_ctx = client.post(
        "/api/v1/knowledge/vocabulary",
        headers=auth,
        json={"word": "framed", "lesson_id": lesson_id, "sentence_id": sid},
    ).json()
    res = client.get(f"/api/v1/knowledge/vocabulary/{with_ctx['id']}/frame", headers=auth)
    if res.status_code == 404:  # audio-only material or ffmpeg missing
        pytest.skip("no frame extractable from test media")
    assert res.status_code == 200
    assert res.headers["content-type"] == "image/jpeg"
    assert len(res.content) > 1000

    # another user's card is not readable
    other = client.post("/api/v1/auth/register", json={"username": "peeker", "password": "secret123"})
    headers = {"Authorization": f"Bearer {other.json()['access_token']}"}
    assert client.get(f"/api/v1/knowledge/vocabulary/{with_ctx['id']}/frame", headers=headers).status_code == 404
