"""Registry of installed language plugins."""

from __future__ import annotations

from .base import LanguagePlugin
from .en import EnglishPlugin

_PLUGINS: dict[str, LanguagePlugin] = {
    "en": EnglishPlugin(),
}


def get_plugin(code: str = "en") -> LanguagePlugin:
    norm = (code or "en").strip().lower()
    if norm not in _PLUGINS:
        raise KeyError(f"Language plugin not installed: {norm}")
    return _PLUGINS[norm]


def list_plugins() -> list[dict]:
    return [
        {"code": p.code, "name": p.name, "native_default": p.native_default}
        for p in _PLUGINS.values()
    ]
