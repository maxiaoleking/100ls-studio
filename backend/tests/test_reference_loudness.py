"""Reference spans are gain-compensated so 原音 is not 10+ LU below the mic."""

import shutil
import subprocess

import pytest

from app.models import Media, Sentence
from app.services.reference import (
    SAMPLE_RATE,
    TARGET_LUFS,
    TARGET_PEAK_DB,
    _I_RE,
    _PEAK_RE,
    ensure_reference_wav,
    reference_file,
)

FFMPEG = shutil.which("ffmpeg")


def _measure_lufs(path) -> tuple[float, float]:
    res = subprocess.run(
        ["ffmpeg", "-hide_banner", "-i", str(path),
         "-af", "ebur128=framelog=quiet,volumedetect", "-f", "null", "-"],
        capture_output=True,
        text=True,
    )
    return float(_I_RE.search(res.stderr).group(1)), float(_PEAK_RE.search(res.stderr).group(1))


@pytest.fixture(scope="module")
def quiet_source(tmp_path_factory):
    d = tmp_path_factory.mktemp("refsrc")
    p = d / "quiet.wav"
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-f", "lavfi",
         "-i", "sine=frequency=440:duration=4", "-af", "volume=-12dB",
         "-ac", "1", "-ar", "48000", str(p)],
        check=True,
    )
    return p


@pytest.mark.skipif(FFMPEG is None, reason="ffmpeg required")
def test_quiet_span_is_loudened_to_target(quiet_source):
    src_lufs, _ = _measure_lufs(quiet_source)
    assert src_lufs < TARGET_LUFS - 15, "fixture must start well below target"

    s = Sentence(id=900001, start_ms=500, end_ms=3500)
    out = ensure_reference_wav(s, Media(), quiet_source)
    assert out is not None and out == reference_file(s.id)

    lufs, peak = _measure_lufs(out)
    assert lufs > src_lufs + 15, f"only raised {lufs - src_lufs:.1f} dB"
    assert abs(lufs - TARGET_LUFS) < 1.5, f"normalized to {lufs} LUFS"
    assert peak <= TARGET_PEAK_DB + 0.5
    probed = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "stream=channels,sample_rate",
         "-of", "csv=p=0", str(out)],
        capture_output=True,
        text=True,
    ).stdout.strip()
    assert probed == f"{SAMPLE_RATE},1"


@pytest.mark.skipif(FFMPEG is None, reason="ffmpeg required")
def test_cached_reference_is_reused(quiet_source):
    s = Sentence(id=900002, start_ms=0, end_ms=2000)
    first = ensure_reference_wav(s, Media(), quiet_source)
    stamp = first.stat().st_mtime_ns
    assert ensure_reference_wav(s, Media(), quiet_source) is not None
    assert first.stat().st_mtime_ns == stamp
