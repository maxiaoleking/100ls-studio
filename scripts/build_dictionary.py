#!/usr/bin/env python3
"""Build the offline dictionary asset shipped inside the backend image.

Source data: ECDICT (https://github.com/skywind3000/ECDICT, MIT / Jar of Bill)
  ecdict.csv  — word, phonetic, definition(en), translation(zh), pos, collins,
                oxford, tag, bnc, frq, exchange, detail, audio
Run once on a dev machine, commit the sqlite, the server never fetches anything.

    python3 scripts/build_dictionary.py --src /tmp/ecdict.csv
"""

from __future__ import annotations

import argparse
import csv
import re
import sqlite3
import sys
from collections import Counter
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
DEFAULT_OUT = REPO / "backend" / "app" / "data" / "dict" / "ecdict.sqlite"
CORPUS_FILES = [
    REPO / "backend" / "app" / "data" / "script_sentences.json",
    *(REPO / "backend" / "app" / "data" / "bobs-burgers-s01").glob("*.json"),
]
TOKEN_RE = re.compile(r"[A-Za-z][A-Za-z'\u2019-]*")
# ECDICT is full of domain junk (医/化/计...) and entries with no Chinese gloss.
JUNK_MARKS = ("[医]", "[化]", "[计]", "[电子]", "[机]", "[经]", "[法]", "[建]")
MAX_PHRASE_TOKENS = 4
# exchange keys that name an inflected form of the row's own word
INFLECTION_KEYS = {"p", "d", "i", "3", "r", "t", "s"}


def corpus_tokens() -> set[str]:
    import json

    out: set[str] = set()
    for path in CORPUS_FILES:
        if not path.exists():
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (ValueError, OSError) as exc:
            print(f"skip {path.name}: {exc}", file=sys.stderr)
            continue
        texts: list[str] = []
        if isinstance(data, dict):
            for key in ("sentences",):
                for item in data.get(key, []) or []:
                    texts.append(str(item.get("text") or item.get("text_en") or ""))
            for items in data.values():
                if isinstance(items, list):
                    for item in items:
                        if isinstance(item, dict):
                            texts.append(str(item.get("text") or item.get("text_en") or ""))
        elif isinstance(data, list):
            for item in data:
                if isinstance(item, dict):
                    texts.append(str(item.get("text") or item.get("text_en") or ""))
        for text in texts:
            for tok in TOKEN_RE.findall(text):
                out.add(tok.lower())
                if "'" in tok or "\u2019" in tok:
                    out.add(re.sub(r"['\u2019]", "", tok).lower())
    return out


def parse_int(value: str | None) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def s(row: dict[str, str | None], key: str) -> str:
    return (row.get(key) or "").strip()


def keep(row: dict[str, str], corpus: set[str], stats: Counter) -> bool:
    word = s(row, "word")
    translation = s(row, "translation")
    if not word or not translation:
        stats["no_gloss"] += 1
        return False
    if any(mark in translation for mark in JUNK_MARKS) and not (
        parse_int(row["collins"]) or parse_int(row["bnc"])
    ):
        stats["domain_junk"] += 1
        return False
    tokens = word.split()
    is_word = len(tokens) == 1
    if len(tokens) > MAX_PHRASE_TOKENS:
        stats["too_long"] += 1
        return False
    common = (
        parse_int(row["collins"]) > 0
        or parse_int(row["oxford"]) > 0
        or parse_int(row["bnc"]) > 0
        or parse_int(row["frq"]) > 0
        or bool(s(row, "tag"))
    )
    in_corpus = is_word and word.lower() in corpus
    if is_word:
        if common or in_corpus:
            stats["kept_word"] += 1
            return True
        stats["uncommon_word"] += 1
        return False
    if common:
        stats["kept_phrase"] += 1
        return True
    stats["uncommon_phrase"] += 1
    return False


def iter_rows(fh):
    """ECDICT rows, tolerant of a truncated final record (partial download)."""
    reader = csv.DictReader(fh)
    fields = tuple(reader.fieldnames or ())
    while True:
        try:
            raw = next(reader)
        except StopIteration:
            return
        except csv.Error:
            return
        yield {key: (raw.get(key) or "") for key in fields}


def build(src: Path, out: Path) -> None:
    corpus = corpus_tokens()
    print(f"corpus tokens: {len(corpus)}", file=sys.stderr)

    con = sqlite3.connect(out)
    con.executescript(
        """
        CREATE TABLE IF NOT EXISTS words(
            word TEXT PRIMARY KEY, phonetic TEXT, translation TEXT,
            pos TEXT, collins INTEGER, oxford INTEGER, tag TEXT,
            bnc INTEGER, frq INTEGER, exchange TEXT
        );
        CREATE TABLE IF NOT EXISTS lemma(inflected TEXT PRIMARY KEY, base TEXT);
        CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
        DELETE FROM words; DELETE FROM lemma; DELETE FROM meta;
        """
    )
    stats: Counter = Counter()
    rows_buf: list[tuple] = []
    lemma_buf: dict[str, str] = {}
    total = 0

    with src.open(newline="", encoding="utf-8") as fh:
        for row in iter_rows(fh):
            total += 1
            if not keep(row, corpus, stats):
                continue
            word = row["word"].strip()
            exchange = row.get("exchange", "").strip()
            rows_buf.append(
                (
                    word,
                    row.get("phonetic", "").strip(),
                    (row.get("translation") or "").strip(),
                    row.get("pos", "").strip(),
                    parse_int(row.get("collins", "")),
                    parse_int(row.get("oxford", "")),
                    row.get("tag", "").strip(),
                    parse_int(row.get("bnc", "")),
                    parse_int(row.get("frq", "")),
                    exchange,
                )
            )
            # exchange "0:<base>" points back at the lemma of an inflected entry
            for part in exchange.split("/"):
                if part.startswith("0:"):
                    base = part[2:].strip()
                    if base and base != word:
                        lemma_buf[word.lower()] = base.lower()
                    break
            # and the reverse direction: inflections listed on a kept base row,
            # so a dropped form like "succeeded" still resolves to "succeed"
            for part in exchange.split("/"):
                key, sep, form = part.partition(":")
                if sep and key in INFLECTION_KEYS:
                    form = form.strip().lower()
                    if form and form != word.lower():
                        lemma_buf.setdefault(form, word.lower())

    con.executemany("INSERT INTO words VALUES (?,?,?,?,?,?,?,?,?,?)", rows_buf)
    con.executemany("INSERT INTO lemma VALUES (?,?)", sorted(lemma_buf.items()))
    con.executemany(
        "INSERT INTO meta VALUES (?,?)",
        [
            ("source", "ECDICT https://github.com/skywind3000/ECDICT"),
            ("license", "ECDICT is MIT licensed; see the upstream repo"),
            ("source_rows", str(total)),
            ("filter", "glossed, collins/oxford/bnc/frq/tag or in-course token"),
        ],
    )
    con.commit()
    con.execute("VACUUM")
    con.close()

    size_mb = out.stat().st_size / 1_048_576
    print(
        f"scanned {total} rows -> words {len(rows_buf)}, lemma {len(lemma_buf)}, "
        f"{size_mb:.2f} MB\n  " + "  ".join(f"{k}={v}" for k, v in sorted(stats.items())),
        file=sys.stderr,
    )


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True, type=Path, help="path to ECDICT ecdict.csv")
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = ap.parse_args()
    if not args.src.exists():
        print(f"no such file: {args.src}", file=sys.stderr)
        return 1
    args.out.parent.mkdir(parents=True, exist_ok=True)
    build(args.src, args.out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
