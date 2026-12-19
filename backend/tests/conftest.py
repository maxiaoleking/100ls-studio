import os
import shutil
import subprocess
import tempfile
from pathlib import Path

# Environment must be set before app modules are imported (settings are cached).
_TMP = Path(tempfile.mkdtemp(prefix="100ls-test-"))
os.environ.update(
    DATABASE_URL=f"sqlite:///{_TMP}/test.db",
    MEDIA_SOURCE=str(_TMP / "media"),
    RECORDINGS_DIR=str(_TMP / "recordings"),
    PROCESSED_DIR=str(_TMP / "processed"),
    SECRET_KEY="test-secret",
    BOOTSTRAP_USER="tester",
    BOOTSTRAP_PASSWORD="pass1234",
)

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.seed import seed  # noqa: E402

FFMPEG = shutil.which("ffmpeg")

SRT_CONTENT = (
    "1\n00:00:01,000 --> 00:00:03,000\nHello there.\n\n"
    "2\n00:00:04,000 --> 00:00:06,500\nHow are you doing today?\n"
)


def _make_media(root: Path):
    sub_dir = root / "TestCourse"
    sub_dir.mkdir(parents=True, exist_ok=True)
    srt = _TMP / "subs.srt"
    srt.write_text(SRT_CONTENT)
    subprocess.run(
        [
            FFMPEG, "-v", "error", "-y",
            "-f", "lavfi", "-i", "testsrc=duration=8:size=320x240:rate=15",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=8",
            "-i", str(srt),
            "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-c:s", "srt",
            str(sub_dir / "TestCourse_part01_subbed.mkv"),
        ],
        check=True,
    )
    subprocess.run(
        [
            FFMPEG, "-v", "error", "-y",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=8",
            "-c:a", "libmp3lame",
            str(sub_dir / "TestCourse_part01_subbed.mp3"),
        ],
        check=True,
    )


@pytest.fixture(scope="session")
def client():
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    seed()
    media_root = Path(os.environ["MEDIA_SOURCE"])
    media_root.mkdir(parents=True, exist_ok=True)
    if FFMPEG:
        _make_media(media_root)
    with TestClient(app) as c:
        yield c


@pytest.fixture(scope="session")
def auth(client):
    res = client.post(
        "/api/v1/auth/login", json={"username": "tester", "password": "pass1234"}
    )
    assert res.status_code == 200, res.text
    token = res.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture(scope="module")
def pool(client, auth):
    """(sentence_id, lesson_id) for every sentence the test import produced."""
    assert client.post("/api/v1/admin/scan-media", headers=auth).status_code == 200
    out = []
    for level in client.get("/api/v1/levels", headers=auth).json():
        for course in level["courses"]:
            detail = client.get(f"/api/v1/courses/{course['id']}", headers=auth).json()
            for lesson in detail["lessons"]:
                if lesson["sentence_count"]:
                    full = client.get(f"/api/v1/lessons/{lesson['id']}", headers=auth).json()
                    out += [(s["id"], lesson["id"]) for s in full["sentences"]]
    if len(out) < 2:
        pytest.skip("need at least 2 imported sentences")
    return out
