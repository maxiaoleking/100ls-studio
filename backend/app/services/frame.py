"""Grab one video frame at a sentence timestamp for the vocabulary card.

Cards show where a word was first met, so the frame is cut server-side with
ffmpeg (same cache pattern as refwav) into processed_dir/vocabframe/{kind}_{id}.jpg.
Hard-subtitled material conveniently brings the original line along with it.
"""

import logging
import subprocess
from pathlib import Path

from ..config import get_settings
from ..models import Media

logger = logging.getLogger("frame")

FRAME_WIDTH = 640
FRAME_QUALITY = "4"  # lower is better for -q:v (mjpeg)
# 生词卡帧与课时封面分目录存：清扫/排查时能按目录判断是谁长的
FRAME_DIR = {"vocabulary": "vocabframe", "phrase": "vocabframe", "lesson": "lessoncover"}


def frame_file(kind: str, item_id: int) -> Path:
    subdir = FRAME_DIR.get(kind, "vocabframe")
    return Path(get_settings().processed_dir) / subdir / f"{kind}_{item_id}.jpg"


def ensure_frame(kind: str, item_id: int, media: Media | None, source: Path | None, at_sec: int) -> Path | None:
    if media is None or source is None or not source.exists():
        return None
    if media.kind != "video":
        return None
    out = frame_file(kind, item_id)
    if out.exists() and out.stat().st_size > 0:
        return out
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.name + ".part")
    cmd = [
        "ffmpeg", "-v", "error", "-y",
        "-ss", str(max(0, at_sec)),
        "-i", str(source),
        "-frames:v", "1",
        "-vf", f"scale={FRAME_WIDTH}:-2",
        "-q:v", FRAME_QUALITY,
        "-f", "image2", str(tmp),
    ]
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    except subprocess.TimeoutExpired:
        res = None
    if res is None or res.returncode != 0:
        tmp.unlink(missing_ok=True)
        logger.warning("frame failed %s/%s: %s", kind, item_id, (res.stderr if res else "timeout")[:200])
        return None
    if not tmp.exists() or tmp.stat().st_size == 0:
        tmp.unlink(missing_ok=True)
        return None
    tmp.replace(out)
    return out


def source_for_media(media: Media | None) -> Path | None:
    """Prefer the WebKit-safe remux, fall back to the original file."""
    if media is None:
        return None
    from .playback import playback_file

    if media.playback_path:
        candidate = playback_file(media)
        if candidate.exists():
            return candidate
    return Path(get_settings().media_source) / media.source_path
