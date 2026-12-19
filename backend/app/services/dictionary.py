"""Offline English→Chinese lookup backed by a pruned ECDICT sqlite asset.

The asset is built once on a dev machine (scripts/build_dictionary.py) and ships
inside the backend image, so lookups never touch the network.
"""

from __future__ import annotations

import sqlite3
import threading
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent.parent / "data" / "dict" / "ecdict.sqlite"

# ECDICT `exchange` keys → what learners call them
FORM_LABELS = {
    "p": "过去式",
    "d": "过去分词",
    "i": "现在分词",
    "3": "三单",
    "r": "比较级",
    "t": "最高级",
    "s": "复数",
}

_local = threading.local()


def available() -> bool:
    return DB_PATH.exists()


def _miss(query: str) -> dict:
    return {
        "query": query,
        "found": False,
        "source": "miss",
        "word": (query or "").strip().lower(),
        "phonetic": "",
        "meaning_zh": "",
        "lemma": "",
        "forms": [],
    }


def _conn() -> sqlite3.Connection:
    con = getattr(_local, "con", None)
    if con is None:
        con = sqlite3.connect(f"file:{DB_PATH}?mode=ro", uri=True)
        con.row_factory = sqlite3.Row
        _local.con = con
    return con


def _row(key: str) -> sqlite3.Row | None:
    return _conn().execute(
        "SELECT * FROM words WHERE lower(word) = lower(?)", (key,)
    ).fetchone()


def _forms(exchange: str) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    for part in (exchange or "").split("/"):
        if ":" not in part:
            continue
        tag, _, value = part.partition(":")
        label = FORM_LABELS.get(tag)
        if label and value:
            out.append({"label": label, "word": value})
    return out


def _meaning(row: sqlite3.Row) -> str:
    return (row["translation"] or "").replace("\\n", "\n").strip()


def _base_of(row: sqlite3.Row) -> str:
    """ECDICT marks an inflected entry with `0:<lemma>` in its exchange field."""
    for part in (row["exchange"] or "").split("/"):
        if part.startswith("0:"):
            return part[2:].strip()
    return ""


def _out(row: sqlite3.Row, source: str, query: str, lemma: str = "") -> dict:
    forms_row = _row(lemma) if lemma and lemma.lower() != row["word"].lower() else row
    return {
        "query": query,
        "found": True,
        "source": source,
        "word": row["word"],
        "phonetic": row["phonetic"] or "",
        "meaning_zh": _meaning(row),
        "lemma": lemma,
        "forms": _forms((forms_row or row)["exchange"]),
    }


def lookup(query: str) -> dict:
    if not available():
        return _miss(query)
    raw = (query or "").strip().strip(".,!?;:()“”\"‘’'")
    if not raw:
        return _miss(query)

    for candidate in (raw, raw.replace("\u2019", "'"), raw.replace("'", "")):
        row = _row(candidate)
        if row is not None:
            return _out(row, "exact", query, lemma=_base_of(row))

    # form ECDICT only carries in the lemma table
    hit = _conn().execute(
        "SELECT base FROM lemma WHERE lower(inflected) = lower(?)", (raw,)
    ).fetchone()
    if hit is not None:
        row = _row(hit["base"])
        if row is not None:
            return _out(row, "lemma", query, lemma=hit["base"])

    return _miss(query)
