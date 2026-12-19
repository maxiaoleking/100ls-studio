"""Offline dictionary: pruned ECDICT asset lookups incl. lemma resolution."""

import sqlite3

import pytest

from app.services import dictionary

WORDS = [
    # word, phonetic, translation, pos, collins, oxford, tag, bnc, frq, exchange
    ("run", "rʌn", "v. 跑；经营\nn. 奔跑", "", 0, 1, "zk", 100, 200, "p:ran/i:running/3:runs/d:run"),
    ("running", "rʌnɪŋ", "(run 的现在分词) 奔跑", "", 0, 0, "", 0, 0, "0:run/1:i"),
    ("abet", "ə'bet", "vt. 教唆；煽动", "", 0, 0, "gre", 0, 0, "s:abets/i:abetting/p:abetted"),
    ("big", "bɪg", "a. 大的", "", 1, 1, "", 5, 5, "r:bigger/t:biggest"),
]


@pytest.fixture()
def dict_db(tmp_path, monkeypatch):
    path = tmp_path / "ecdict.sqlite"
    con = sqlite3.connect(path)
    con.executescript(
        """
        CREATE TABLE words(word TEXT PRIMARY KEY, phonetic TEXT, translation TEXT,
                           pos TEXT, collins INTEGER, oxford INTEGER, tag TEXT,
                           bnc INTEGER, frq INTEGER, exchange TEXT);
        CREATE TABLE lemma(inflected TEXT PRIMARY KEY, base TEXT);
        CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
        """
    )
    con.executemany("INSERT INTO words VALUES (?,?,?,?,?,?,?,?,?,?)", WORDS)
    # a form ECDICT only carries in the lemma table
    con.execute("INSERT INTO lemma VALUES ('abetting', 'abet')")
    con.commit()
    con.close()
    monkeypatch.setattr(dictionary, "DB_PATH", path)
    monkeypatch.setattr(dictionary._local, "con", None, raising=False)
    yield path
    monkeypatch.setattr(dictionary._local, "con", None, raising=False)


def test_lookup_exact_and_case_insensitive(dict_db):
    hit = dictionary.lookup("RUN")
    assert hit["found"] and hit["word"] == "run"
    assert hit["phonetic"] == "rʌn"
    assert "跑" in hit["meaning_zh"]
    assert {"label": "过去式", "word": "ran"} in hit["forms"]


def test_lookup_strips_trailing_punctuation(dict_db):
    assert dictionary.lookup("big,")["word"] == "big"


def test_inflected_entry_reports_lemma_and_base_forms(dict_db):
    hit = dictionary.lookup("running")
    assert hit["found"] and hit["word"] == "running"
    assert hit["lemma"] == "run"
    assert {"label": "三单", "word": "runs"} in hit["forms"]


def test_lemma_table_fallback(dict_db):
    hit = dictionary.lookup("abetting")
    assert hit["found"] and hit["source"] == "lemma" and hit["word"] == "abet"


def test_miss_and_empty(dict_db):
    miss = dictionary.lookup("quixoticality")
    assert not miss["found"] and miss["source"] == "miss"
    assert not dictionary.lookup("   ")["found"]


def test_missing_asset_degrades_to_miss(tmp_path, monkeypatch):
    monkeypatch.setattr(dictionary, "DB_PATH", tmp_path / "absent.sqlite")
    monkeypatch.setattr(dictionary._local, "con", None, raising=False)
    assert not dictionary.lookup("run")["found"]


def test_dictionary_endpoint(client, auth, dict_db):
    res = client.get("/api/v1/knowledge/dictionary?q=run", headers=auth)
    assert res.status_code == 200, res.text
    assert res.json()["meaning_zh"].startswith("v. 跑")
    assert client.get("/api/v1/knowledge/dictionary", headers=auth).status_code == 422
    assert client.get("/api/v1/knowledge/dictionary?q=run").status_code == 401
