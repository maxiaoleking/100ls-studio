"""Lossless remux of containers WebKit cannot play (MKV/AVI/...) into MP4/M4A.

iPad Safari/Chrome are WebKit-based and reject Matroska even when the codecs
inside are H.264+AAC, so a stream-copy remux is generated under
processed_dir/playback/ and served at /playback/. Originals are never touched.
"""

import logging
import subprocess
from pathlib import Path

from ..config import get_settings
from ..models import Media

logger = logging.getLogger("playback")

WEB_SAFE_EXTS = {".mp4", ".m4v", ".mp3", ".m4a", ".aac", ".wav", ".webm", ".ogg", ".opus"}


def needs_playback(media: Media) -> bool:
    return media.kind in ("video", "audio") and Path(media.source_path).suffix.lower() not in WEB_SAFE_EXTS


def playback_file(media: Media) -> Path:
    ext = ".m4a" if media.kind == "audio" else ".mp4"
    return Path(get_settings().processed_dir) / "playback" / f"{media.id}{ext}"


def ensure_playback(media: Media, source: Path) -> str | None:
    """Remux `source` into a WebKit-safe file when needed; returns filename or None."""
    if not needs_playback(media):
        return None
    out = playback_file(media)
    if out.exists() and out.stat().st_size > 0:
        return out.name
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.name + ".part")
    if media.kind == "audio":
        mapping = ["-map", "0:a:0", "-c", "copy"]
    else:
        mapping = ["-map", "0:v:0", "-map", "0:a:0?", "-c", "copy", "-movflags", "+faststart"]
    res = subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-i", str(source), *mapping, "-f", "mp4", str(tmp)],
        capture_output=True,
        text=True,
        timeout=3600,
    )
    if res.returncode != 0:
        tmp.unlink(missing_ok=True)
        logger.warning("remux failed for media %s: %s", media.id, res.stderr[:300])
        return None
    tmp.replace(out)
    logger.info("remuxed media %s -> %s", media.id, out.name)
    return out.name
