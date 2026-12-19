import pytest

from app.plugins import get_plugin, list_plugins


def test_en_plugin_tokenize_and_normalize():
    en = get_plugin("en")
    assert en.code == "en"
    assert en.asr_language() == "en"

    tokens = en.tokenize("Don't worry, it's VLAN.")
    words = [t.normalized for t in tokens if t.is_word]
    assert words == ["don't", "worry", "it's", "vlan"]

    norm = en.normalize_for_diff("Don't worry, it's fine!")
    assert norm == ["do", "not", "worry", "it", "is", "fine"]


def test_languages_endpoint_and_unknown_plugin(client):
    r = client.get("/api/v1/languages")
    assert r.status_code == 200
    langs = r.json()
    assert any(x["code"] == "en" for x in langs)

    with pytest.raises(KeyError):
        get_plugin("klingon")
    assert len(list_plugins()) >= 1
