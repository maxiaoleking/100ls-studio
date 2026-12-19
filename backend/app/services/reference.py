"""Extract a small mono 16k WAV of one sentence span for offline scoring.

The paced shadowing trainer compares the learner's recording against the exact
reference span; shipping the whole part media to the browser for analysis would
be wasteful, so ffmpeg cuts [start_ms, end_ms] from the WebKit-safe playback file
into processed_dir/refwav/{sentence_id}.wav (cached).

Movie/TV mixes put dialogue in the centre channel at a low absolute level
(measured -34..-44 LUFS here) while a laptop mic lands around -20..-26 LUFS, so
the raw cut plays far quieter than the learner's own recording. Each span is
therefore gain-compensated to TARGET_LUFS before caching.
"""

import logging
import re
import subprocess
from pathlib import Path

from ..config import get_settings
from ..models import Media, Sentence

logger = logging.getLogger("reference")

SAMPLE_RATE = 16000
TARGET_LUFS = -16.0
TARGET_PEAK_DB = -1.0
MAX_BOOST_DB = 20.0  # beyond this a span is near-silence and only hiss would be raised
MAX_CUT_DB = 12.0
SKIP_GAIN_DB = 0.5

_I_RE = re.compile(r"^\s*I:\s*(-?[0-9.]+)\s+LUFS", re.M)
_PEAK_RE = re.compile(r"max_volume:\s*(-?[0-9.]+)\s*dB")


def reference_file(sentence_id: int) -> Path:
    return Path(get_settings().processed_dir) / "refwav" / f"{sentence_id}.wav"


def _run(args: list[str]) -> subprocess.CompletedProcess[str] | None:
    try:
        return subprocess.run(args, capture_output=True, text=True, timeout=300)
    except subprocess.TimeoutExpired:
        return None


def _normalization_gain(path: Path) -> float:
    """Fixed gain (dB) bringing the span to target loudness without clipping."""
    res = _run(
        ["ffmpeg", "-hide_banner", "-i", str(path),
         "-af", "ebur128=framelog=quiet,volumedetect", "-f", "null", "-"]
    )
    if res is None:
        return 0.0
    loud, peak = _I_RE.search(res.stderr), _PEAK_RE.search(res.stderr)
    if not loud or not peak:
        logger.warning("reference loudness unreadable for %s", path.name)
        return 0.0
    gain = min(TARGET_LUFS - float(loud.group(1)), TARGET_PEAK_DB - float(peak.group(1)))
    return max(-MAX_CUT_DB, min(MAX_BOOST_DB, gain))


def ensure_reference_wav(sentence: Sentence, media: Media | None, source: Path | None) -> Path | None:
    if media is None or source is None or not source.exists():
        return None
    out = reference_file(sentence.id)
    if out.exists() and out.stat().st_size > 0:
        return out
    out.parent.mkdir(parents=True, exist_ok=True)
    raw = out.with_name(out.name + ".raw.part")
    res = _run(
        [
            "ffmpeg", "-v", "error", "-y",
            "-ss", f"{sentence.start_ms / 1000.0:.3f}",
            "-to", f"{sentence.end_ms / 1000.0:.3f}",
            "-i", str(source),
            "-map", "0:a:0", "-ac", "1", "-ar", str(SAMPLE_RATE),
            "-f", "wav", str(raw),
        ]
    )
    if (
        res is None
        or res.returncode != 0
        or not raw.exists()
        or raw.stat().st_size == 0
    ):
        raw.unlink(missing_ok=True)
        logger.warning("reference wav failed sentence %s: %s", sentence.id, (res.stderr if res else "timeout")[:300])
        return None

    gain = _normalization_gain(raw)
    if abs(gain) < SKIP_GAIN_DB:
        raw.replace(out)
        return out

    tmp = out.with_name(out.name + ".part")
    res = _run(
        [
            "ffmpeg", "-v", "error", "-y", "-i", str(raw),
            "-af", f"volume={gain:.2f}dB",
            "-ac", "1", "-ar", str(SAMPLE_RATE), "-f", "wav", str(tmp),
        ]
    )
    raw.unlink(missing_ok=True)
    if res is None or res.returncode != 0 or not tmp.exists() or tmp.stat().st_size == 0:
        tmp.unlink(missing_ok=True)
        logger.warning("reference gain pass failed sentence %s", sentence.id)
        return None
    tmp.replace(out)
    return out
