import csv
import io

import pytest

from app.db import SessionLocal
from app.models import User
from app.security import hash_password


def _make_user(client, username: str, password: str) -> dict:
    db = SessionLocal()
    try:
        db.add(
            User(
                username=username,
                password_hash=hash_password(password),
                display_name=username,
                role="learner",
            )
        )
        db.commit()
    finally:
        db.close()
    res = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


WORD = "pursuit-export"
PHRASE = "the pursuit of happiness"
TAB_MEANING = "追求\t幸福\n第二行"  # 导出的 TSV 里绝不能出现制表符/换行


@pytest.fixture(scope="module")
def seeded(client, auth, pool):
    """三类词条各一条 + 一条复习卡；建一次就够（重复 POST 会 409）。"""
    sid, lid = pool[0]
    res = client.post(
        "/api/v1/knowledge/vocabulary",
        headers=auth,
        json={
            "word": WORD,
            "phonetic": "/pərˈsuːt/",
            "meaning_zh": "追求",
            "example": "The pursuit of happiness.",
            "lesson_id": lid,
            "sentence_id": sid,
        },
    )
    assert res.status_code == 201, res.text
    vocab_id = res.json()["id"]

    phrase = client.post(
        "/api/v1/knowledge/phrases",
        headers=auth,
        json={"text": PHRASE, "meaning_zh": TAB_MEANING, "example": "It is about {PHRASE}."},
    )
    assert phrase.status_code == 201, phrase.text
    pattern = client.post(
        "/api/v1/knowledge/patterns",
        headers=auth,
        json={"pattern": "It is about X", "meaning_zh": "关于某事", "examples": ["a", "b"]},
    )
    assert pattern.status_code == 201, pattern.text
    added = client.post(
        "/api/v1/review/add",
        headers=auth,
        json={"item_type": "vocabulary", "item_id": vocab_id},
    )
    assert added.status_code == 200, added.text

    yield vocab_id

    # 别的模块假设生词本是空的（test_knowledge 末尾断言列表为空），用完清干净
    for path, pk in (
        ("vocabulary", vocab_id),
        ("phrases", phrase.json()["id"]),
        ("patterns", pattern.json()["id"]),
    ):
        assert client.delete(f"/api/v1/knowledge/{path}/{pk}", headers=auth).status_code == 204


def test_export_requires_auth(client):
    assert client.get("/api/v1/export/vocabulary").status_code == 401
    assert client.get("/api/v1/export/data").status_code == 401


def test_csv_round_trips_every_field(client, auth, pool, seeded):
    vocab_id = seeded
    res = client.get("/api/v1/export/vocabulary?format=csv", headers=auth)
    assert res.status_code == 200
    assert res.headers["content-disposition"].startswith('attachment; filename="ls100-vocab-')
    # Excel 双击要靠 BOM 才不乱码
    assert res.content.startswith(b"\xef\xbb\xbf")

    text = res.content.decode("utf-8-sig")
    rows = list(csv.reader(io.StringIO(text)))
    header, data = rows[0], rows[1:]
    assert header[:3] == ["type", "term", "phonetic"]
    assert all(len(r) == len(header) for r in data)

    word_row = next(r for r in data if r[1] == WORD)
    assert dict(zip(header, word_row))["type"] == "word"
    assert dict(zip(header, word_row))["sentence_id"] == str(pool[0][0])
    # 回链指向单句精听页，时间戳缺省时取句子自己的 start_ms
    assert dict(zip(header, word_row))["link"].endswith(f"/lesson/{pool[0][1]}/train/{pool[0][0]}")
    assert int(dict(zip(header, word_row))["timestamp_sec"]) >= 0

    pattern_row = next(r for r in data if r[0] == "pattern")
    assert dict(zip(header, pattern_row))["example"] == "a / b"
    assert dict(zip(header, pattern_row))["link"] == ""  # 句型卡没有出处


def test_anki_tsv_keeps_one_line_per_row(client, auth, pool, seeded):
    res = client.get("/api/v1/export/vocabulary?format=anki", headers=auth)
    assert res.status_code == 200
    assert res.headers["content-type"].startswith("text/tab-separated-values")
    # Anki 只认行首的 `#`：Excel 用的 BOM 会把第一条指令弄瞎，所以 TSV 必须裸 UTF-8 开头
    assert not res.content.startswith(b"\xef\xbb\xbf")
    assert res.content.startswith(b"#separator:Tab")
    text = res.content.decode("utf-8")
    lines = text.splitlines()

    directives = [line for line in lines if line.startswith("#")]
    assert directives[0] == "#separator:Tab"
    assert directives[1] == "#html:false"
    assert directives[2] == "#deck:100LS"
    assert directives[3].startswith("#columns:")
    columns = directives[3][len("#columns:") :].split("\t")
    assert columns[0] == "type" and len(columns) == 11

    body = [line for line in lines if not line.startswith("#")]
    assert body, "至少要有数据行"
    for line in body:
        fields = line.split("\t")
        assert len(fields) == len(columns), f"列数不对齐: {line!r}"
    phrase_line = next(line for line in body if PHRASE in line)
    meaning = phrase_line.split("\t")[3]
    assert meaning == "追求 幸福 第二行"  # 制表符与换行都被压成空格


def test_json_dump_covers_own_rows_only(client, auth, seeded):
    vocab_id = seeded
    mine = client.get("/api/v1/export/data", headers=auth).json()

    assert mine["app"] == "100LS"
    assert mine["user"]["username"] == "tester"
    assert mine["counts"]["vocabulary"] == len(mine["vocabulary"])
    assert vocab_id in {v["id"] for v in mine["vocabulary"]}
    for key in (
        "phrases",
        "sentence_patterns",
        "review_items",
        "lesson_progress",
        "sentence_progress",
        "practice_sessions",
        "pronunciation_scores",
        "daily_statistics",
        "xp_events",
        "streak_events",
        "recordings",
    ):
        assert isinstance(mine[key], list)
    assert any(r["item_type"] == "vocabulary" and r["item_id"] == vocab_id for r in mine["review_items"])
    # 录音只导元数据，不导路径之外的东西
    for rec in mine["recordings"]:
        assert set(rec) <= {
            "id", "user_id", "sentence_id", "lesson_id", "activity", "file_path",
            "mime_type", "duration_ms", "size_bytes", "created_at", "updated_at",
        }

    other_auth = _make_user(client, "export-outsider", "pass1234")
    theirs = client.get("/api/v1/export/data", headers=other_auth).json()
    assert theirs["vocabulary"] == []
    assert theirs["user"]["username"] == "export-outsider"
    outsider_csv = client.get("/api/v1/export/vocabulary?format=csv", headers=other_auth)
    assert WORD not in outsider_csv.content.decode("utf-8-sig")

    db = SessionLocal()
    try:
        db.query(User).filter_by(username="export-outsider").delete()
        db.commit()
    finally:
        db.close()
