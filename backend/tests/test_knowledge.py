from app.db import SessionLocal
from app.models import User
from app.security import hash_password


def _make_user(username: str, password: str) -> int:
    db = SessionLocal()
    try:
        u = User(
            username=username, password_hash=hash_password(password),
            display_name=username, role="learner",
        )
        db.add(u)
        db.commit()
        return u.id
    finally:
        db.close()


def _login(client, username: str, password: str) -> dict:
    res = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def test_vocabulary_crud(client, auth):
    res = client.post(
        "/api/v1/knowledge/vocabulary", headers=auth,
        json={"word": "  pursuit  ", "phonetic": "/pərˈsuːt/", "meaning_zh": "追求", "example": "The pursuit of happiness."},
    )
    assert res.status_code == 201, res.text
    v = res.json()
    assert v["word"] == "pursuit"  # trimmed
    assert v["meaning_zh"] == "追求"
    assert v["review"] is None

    listing = client.get("/api/v1/knowledge/vocabulary?q=pursu", headers=auth).json()
    assert any(x["id"] == v["id"] for x in listing)

    # search by chinese meaning
    listing_zh = client.get("/api/v1/knowledge/vocabulary?q=追求", headers=auth).json()
    assert any(x["id"] == v["id"] for x in listing_zh)

    patch = client.patch(
        f"/api/v1/knowledge/vocabulary/{v['id']}", headers=auth, json={"meaning_zh": "追求；从事"}
    )
    assert patch.status_code == 200
    assert patch.json()["meaning_zh"] == "追求；从事"
    assert patch.json()["word"] == "pursuit"  # untouched

    dele = client.delete(f"/api/v1/knowledge/vocabulary/{v['id']}", headers=auth)
    assert dele.status_code == 204
    assert client.get("/api/v1/knowledge/vocabulary", headers=auth).json() == []


def test_vocabulary_duplicate_409(client, auth):
    client.post("/api/v1/knowledge/vocabulary", headers=auth, json={"word": "happiness"})
    res = client.post("/api/v1/knowledge/vocabulary", headers=auth, json={"word": "happiness"})
    assert res.status_code == 409
    # empty word rejected
    assert client.post("/api/v1/knowledge/vocabulary", headers=auth, json={"word": "   "}).status_code == 422
    client.delete(
        f"/api/v1/knowledge/vocabulary/{client.get('/api/v1/knowledge/vocabulary?q=happiness', headers=auth).json()[0]['id']}",
        headers=auth,
    )


def test_vocabulary_review_toggle(client, auth):
    v = client.post(
        "/api/v1/knowledge/vocabulary", headers=auth,
        json={"word": "shelter", "meaning_zh": "收容所"},
    ).json()

    add = client.post(
        "/api/v1/review/add", headers=auth, json={"item_type": "vocabulary", "item_id": v["id"]}
    )
    assert add.status_code == 200
    assert add.json()["preview"] == "shelter — 收容所"

    listing = client.get("/api/v1/knowledge/vocabulary?q=shelter", headers=auth).json()
    me = next(x for x in listing if x["id"] == v["id"])
    assert me["review"]["in_review"] is True
    assert me["review"]["state"] == "new"

    queue = client.get("/api/v1/review/queue", headers=auth).json()
    assert any(q["item_type"] == "vocabulary" and q["item_id"] == v["id"] for q in queue)

    rm = client.post(
        "/api/v1/review/remove", headers=auth, json={"item_type": "vocabulary", "item_id": v["id"]}
    )
    assert rm.status_code == 204
    listing2 = client.get("/api/v1/knowledge/vocabulary?q=shelter", headers=auth).json()
    me2 = next(x for x in listing2 if x["id"] == v["id"])
    assert me2["review"] is None

    client.delete(f"/api/v1/knowledge/vocabulary/{v['id']}", headers=auth)


def test_phrase_crud(client, auth):
    p = client.post(
        "/api/v1/knowledge/phrases", headers=auth,
        json={"text": "look forward to", "meaning_zh": "期待", "example": "I look forward to it."},
    )
    assert p.status_code == 201, p.text
    pid = p.json()["id"]
    assert client.get("/api/v1/knowledge/phrases?q=forward", headers=auth).json()[0]["text"] == "look forward to"
    assert client.post("/api/v1/knowledge/phrases", headers=auth, json={"text": "look forward to"}).status_code == 409
    assert client.patch(f"/api/v1/knowledge/phrases/{pid}", headers=auth, json={"meaning_zh": "盼望"}).json()["meaning_zh"] == "盼望"
    assert client.delete(f"/api/v1/knowledge/phrases/{pid}", headers=auth).status_code == 204


def test_pattern_crud_and_review(client, auth):
    sp = client.post(
        "/api/v1/knowledge/patterns", headers=auth,
        json={"pattern": "I don't know how to...", "examples": ["I don't know how to swim."], "meaning_zh": "我不知道如何…"},
    )
    assert sp.status_code == 201, sp.text
    spid = sp.json()["id"]
    assert sp.json()["examples"] == ["I don't know how to swim."]

    add = client.post("/api/v1/review/add", headers=auth, json={"item_type": "pattern", "item_id": spid})
    assert add.json()["preview"] == "I don't know how to... — 我不知道如何…"

    patch = client.patch(f"/api/v1/knowledge/patterns/{spid}", headers=auth, json={"examples": ["a", "b"]})
    assert patch.json()["examples"] == ["a", "b"]

    # deleting pattern also clears its review item
    assert client.delete(f"/api/v1/knowledge/patterns/{spid}", headers=auth).status_code == 204
    queue = client.get("/api/v1/review/queue", headers=auth).json()
    assert not any(q["item_type"] == "pattern" and q["item_id"] == spid for q in queue)


def test_ownership_isolation(client, auth):
    _make_user("alice", "alicepass1")
    alice = _login(client, "alice", "alicepass1")

    # alice creates a word
    av = client.post("/api/v1/knowledge/vocabulary", headers=alice, json={"word": "serendipity", "meaning_zh": "机缘巧合"})
    assert av.status_code == 201
    avid = av.json()["id"]

    # tester cannot see it in their list
    tester_list = client.get("/api/v1/knowledge/vocabulary?q=serendipity", headers=auth).json()
    assert all(x["id"] != avid for x in tester_list)

    # tester cannot patch or delete it
    assert client.patch(f"/api/v1/knowledge/vocabulary/{avid}", headers=auth, json={"meaning_zh": "hacked"}).status_code == 404
    assert client.delete(f"/api/v1/knowledge/vocabulary/{avid}", headers=auth).status_code == 404

    # alice can still see her own
    alice_list = client.get("/api/v1/knowledge/vocabulary?q=serendipity", headers=alice).json()
    assert any(x["id"] == avid for x in alice_list)

    # same word can exist for both owners (per-user uniqueness)
    tv = client.post("/api/v1/knowledge/vocabulary", headers=auth, json={"word": "serendipity", "meaning_zh": "意外发现"})
    assert tv.status_code == 201
    client.delete(f"/api/v1/knowledge/vocabulary/{tv.json()['id']}", headers=auth)
    client.delete(f"/api/v1/knowledge/vocabulary/{avid}", headers=alice)
