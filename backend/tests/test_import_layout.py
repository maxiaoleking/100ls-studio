"""New-material layout: level directories, sidecar subtitles, script.json."""

import json
import os
import subprocess
import time
from pathlib import Path

import pytest

from conftest import FFMPEG

pytestmark = pytest.mark.skipif(FFMPEG is None, reason="ffmpeg not installed")

BILINGUAL_SRT = (
    "1\n00:00:01,000 --> 00:00:03,000\nHello there.\n你好。\n\n"
    "2\n00:00:04,000 --> 00:00:06,500\nHow are you doing?\n你好吗？\n"
)

SCRIPT_ROWS = [
    {"text": "Time to get up.", "start": 1.0, "end": 3.0, "zh": "该起床了。"},
    {"text": "Come on, we are late.", "start": 4.0, "end": 6.5},
]


def _video(path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            FFMPEG, "-v", "error", "-y",
            "-f", "lavfi", "-i", "testsrc=duration=8:size=320x240:rate=15",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=8",
            "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac",
            str(path),
        ],
        check=True,
    )


@pytest.fixture(scope="module")
def scanned(client, auth):
    root = Path(os.environ["MEDIA_SOURCE"])
    _video(root / "Level 02" / "Everyday English" / "hello.mkv")
    (root / "Level 02" / "Everyday English" / "hello.srt").write_text(BILINGUAL_SRT, encoding="utf-8")

    _video(root / "Level 04" / "Script Course" / "lesson01.mkv")
    (root / "Level 04" / "Script Course" / "lesson01.json").write_text(
        json.dumps({"sentences": SCRIPT_ROWS}), encoding="utf-8"
    )

    # the legacy superseded cut must never come back, whatever it is named
    _video(root / "无字幕分段" / "Legacy Cut" / "part01.mkv")

    sitcom = root / "Level 07" / "Sitcom Night"
    for ep in ("S01E02", "S02E01", "S01E01"):
        _video(sitcom / f"show.{ep}.Chi_Eng.WEBRip.1024X576.mkv")
    (sitcom / "show.S01E01.Chi_Eng.WEBRip.1024X576.json").write_text(
        json.dumps({"sentences": SCRIPT_ROWS}), encoding="utf-8"
    )

    res = client.post("/api/v1/admin/scan-media", headers=auth)
    assert res.status_code == 200, res.text
    return auth


def _course_tree(client, auth, title):
    """Return (level_order, course payload) for an imported course title."""
    for level in client.get("/api/v1/levels", headers=auth).json():
        for course in level["courses"]:
            if course["title"] == title:
                detail = client.get(f"/api/v1/courses/{course['id']}", headers=auth).json()
                return level["order"], detail
    raise AssertionError(f"course {title!r} was not imported")


def _sentences(client, auth, course):
    lesson_id = course["lessons"][0]["id"]
    return client.get(f"/api/v1/lessons/{lesson_id}", headers=auth).json()["sentences"]


def test_sidecar_srt_lands_in_its_level(client, scanned):
    order, course = _course_tree(client, scanned, "Everyday English")
    assert order == 2
    assert course["lessons"][0]["sentence_count"] == 2
    rows = _sentences(client, scanned, course)
    assert rows[0]["text_en"] == "Hello there."
    assert rows[0]["text_zh"] == "你好。"
    assert rows[1]["text_zh"] == "你好吗？"


def test_script_json_wins_and_keeps_optional_zh(client, scanned):
    order, course = _course_tree(client, scanned, "Script Course")
    assert order == 4
    rows = _sentences(client, scanned, course)
    assert [r["text_en"] for r in rows] == ["Time to get up.", "Come on, we are late."]
    assert rows[0]["text_zh"] == "该起床了。"
    assert rows[1]["text_zh"] is None


def test_episode_named_files_become_season_major_lessons(client, scanned):
    order, course = _course_tree(client, scanned, "Sitcom Night")
    assert order == 7
    assert [l["title"] for l in course["lessons"]] == ["S01E01", "S01E02", "S02E01"]
    assert [l["order"] for l in course["lessons"]] == [101, 102, 201]
    first = client.get(f"/api/v1/lessons/{course['lessons'][0]['id']}", headers=scanned).json()
    assert [r["text_en"] for r in first["sentences"]] == ["Time to get up.", "Come on, we are late."]
    assert [l["sentence_count"] for l in course["lessons"][1:]] == [0, 0]


def test_standalone_srt_is_not_a_second_lesson(client, scanned):
    order, course = _course_tree(client, scanned, "Everyday English")
    assert course["level_name"] == "Level 02"
    assert len(course["lessons"]) == 1
    assert course["lessons"][0]["sentence_count"] == 2


def test_legacy_no_subtitle_dir_is_skipped(client, scanned):
    paths = []
    for level in client.get("/api/v1/levels", headers=scanned).json():
        for course in level["courses"]:
            detail = client.get(f"/api/v1/courses/{course['id']}", headers=scanned).json()
            for lesson in detail["lessons"]:
                full = client.get(f"/api/v1/lessons/{lesson['id']}", headers=scanned).json()
                paths += [m["source_path"] for m in full["media"]]
    assert paths, "scan produced no media at all"
    assert not [p for p in paths if "无字幕" in p], paths


def test_rescan_is_idempotent(client, scanned):
    res = client.post("/api/v1/admin/scan-media", headers=scanned)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["media_new"] == 0
    assert body["sentences"] == 0


def test_async_scan_reports_status(client, scanned):
    started = client.post("/api/v1/admin/scan-media/async", headers=scanned)
    assert started.status_code == 200, started.text
    for _ in range(100):
        status = client.get("/api/v1/admin/scan-status", headers=scanned).json()
        if not status["running"]:
            break
        time.sleep(0.2)
    assert status["error"] is None, status["error"]
    assert status["result"]["sentences"] == 0
