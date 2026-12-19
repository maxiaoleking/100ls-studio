"""English language plugin wrapping offline ECDICT and contraction-aware normalization."""

from __future__ import annotations

import re

from ..services import dictionary
from .base import DictEntry, Token

_CONTRACTIONS = {
    "don't": "do not",
    "doesn't": "does not",
    "didn't": "did not",
    "won't": "will not",
    "can't": "cannot",
    "isn't": "is not",
    "aren't": "are not",
    "wasn't": "was not",
    "weren't": "were not",
    "i'm": "i am",
    "you're": "you are",
    "we're": "we are",
    "they're": "they are",
    "it's": "it is",
    "that's": "that is",
    "there's": "there is",
    "i've": "i have",
    "we've": "we have",
    "i'll": "i will",
}


class EnglishPlugin:
    code = "en"
    name = "English"
    native_default = "zh"

    def tokenize(self, text: str) -> list[Token]:
        tokens: list[Token] = []
        for raw in text.split():
            m = re.match(r"^([^A-Za-z0-9']*)([A-Za-z0-9']+)([^A-Za-z0-9']*)$", raw)
            if not m:
                tokens.append(Token(surface=raw, normalized=raw.lower(), is_word=False))
                continue
            lead, core, trail = m.groups()
            if lead:
                tokens.append(Token(surface=lead, normalized=lead, is_word=False))
            tokens.append(Token(surface=core, normalized=core.lower(), is_word=True))
            if trail:
                tokens.append(Token(surface=trail, normalized=trail, is_word=False))
        return tokens

    def lookup(self, surface: str, context: str | None = None) -> DictEntry:
        hit = dictionary.lookup(surface)
        return DictEntry(
            query=hit.get("query", surface),
            found=bool(hit.get("found")),
            source=hit.get("source", "miss"),
            word=hit.get("word", surface.strip().lower()),
            phonetic=hit.get("phonetic", ""),
            meaning_native=hit.get("meaning_zh", ""),
            lemma=hit.get("lemma", ""),
            forms=list(hit.get("forms", [])),
        )

    def normalize_for_diff(self, text: str) -> list[str]:
        out: list[str] = []
        for raw in re.findall(r"[A-Za-z0-9']+", (text or "").lower()):
            out.extend(_CONTRACTIONS.get(raw, raw).split())
        return out

    def asr_language(self) -> str:
        return "en"
