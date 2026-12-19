"""Protocol definitions for pluggable target-language support (en today, ja/es later)."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Protocol


@dataclass(frozen=True)
class Token:
    surface: str
    normalized: str
    is_word: bool = True
    reading: str = ""  # reserved for ja furigana / pinyin / phonetic


@dataclass(frozen=True)
class DictEntry:
    query: str
    found: bool
    source: str
    word: str
    phonetic: str = ""
    meaning_native: str = ""
    lemma: str = ""
    forms: list[dict] = field(default_factory=list)


class LanguagePlugin(Protocol):
    code: str            # ISO 639-1: "en", "ja", "es"
    name: str            # Human-readable name
    native_default: str  # Default gloss language: "zh"

    def tokenize(self, text: str) -> list[Token]:
        """Split a sentence into clickable word/punctuation tokens."""

    def lookup(self, surface: str, context: str | None = None) -> DictEntry:
        """Offline dictionary lookup in the target language."""

    def normalize_for_diff(self, text: str) -> list[str]:
        """Normalize text for Whisper shadowing diff & Earthworm typing checks."""

    def asr_language(self) -> str:
        """Language code passed to faster-whisper."""
