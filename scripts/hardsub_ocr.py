#!/usr/bin/env python3
"""Turn burned-in bilingual subtitles into a 100LS script.json.

Hardsub material (YYeTs rips and friends) ships no subtitle stream, so the only
LAN-only way to get sentences is to read the pixels. macOS Vision does that
locally and accurately -- but only if you ask it for one language at a time:
mixed zh+en recognition mangles English ("unbeleveble", "Gan you").

Pipeline per video:
  1. one ffmpeg pass -> subtitle-band PNGs at --fps (default 2)
  2. OCR the English row of *every* sampled frame, once per EN_VARIANTS scale
  3. group consecutive frames into runs by recognised text -- not by pixel
     diffs: a block-detection pass reliably misses cues whose background is
     static, and picking one frame per block picks the wrong text. One cue is
     the majority reading over all of its frames and scales.
  4. OCR the Chinese row once per run, drop credits, and glue wrapped fragments
     into whole sentences on terminal punctuation

    python3 hardsub_ocr.py extract <video> -o <video-stem>.json [--start 95]
    python3 hardsub_ocr.py runs    <video> --start 95 --end 200   # debug
    python3 hardsub_ocr.py probe   <video> 120,200,300            # debug
"""

from __future__ import annotations

import argparse
import concurrent.futures as cf
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from collections import Counter
from dataclasses import dataclass
from difflib import SequenceMatcher
from pathlib import Path

from PIL import Image, ImageOps

SCRIPT_DIR = Path(__file__).resolve().parent
OCR_BIN = Path(os.environ.get("OCR_VISION_BIN", "/tmp/ocr-bin/ocr_vision"))
OCR_SRC = SCRIPT_DIR / "ocr_vision.swift"
# OCR is dispatched in fixed batches so a wedged Vision worker (see _ocr_batch)
# costs one batch, not the pass. A healthy batch of 400 runs in well under a
# minute, so these timeouts only ever fire on a wedge.
OCR_BATCH = 400
OCR_TIMEOUT_BASE = 90
OCR_TIMEOUT_PER_IMG = 0.4

# Band that holds the whole subtitle block, extracted once per sampled frame.
BAND_X, BAND_Y, BAND_W, BAND_H = 0, 460, 1024, 116
# Within that band the two lines sit in fixed rows. OCR them separately:
# a tight crop of just the English row is what makes Vision read it correctly.
EN_ROW = (0, 60, 1024, 116)
# The subtitle row's box always starts ~0.27 into that crop; a box clipped to
# the crop's top edge is scene text or the Chinese line bleeding in ("O NAO",
# the price board's "60 0520"), which Vision reads as confidently as the rest.
EN_MIN_Y = 0.15
# Vision's mistakes depend on how far the crop was blown up ("zone!" reads as
# "zonel" at 1x, correctly at 2x and 3x). Reading every frame at two scales and
# letting the majority win turns those flaky misreads into correct text.
EN_VARIANTS = ((2, "raw"), (3, "raw"), (2, "gray"))
# Chinese has no single box that wins everywhere: the tall one reads most cues,
# the short upscaled one rescues the lines the tall one misses.
ZH_ROW = (0, 16, 1024, 88)
ZH_SCALE = 1
ZH_FALLBACK_ROW = (0, 22, 1024, 78)
ZH_FALLBACK_SCALE = 2

CJK = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff]")
TERMINAL = re.compile(r"[.!?…:;—][\"'”’]?\s*$")
# A leading dash is the fansub marker for "different speaker": never glue across it.
DASH_START = re.compile(r"^[-–—]")
QUOTE_ONLY = re.compile(r"^[\"'“”‘’()\[\]·•\-]+$")
# End-credit slugs and fansub boilerplate that Vision happily reads back.
CREDIT_RE = re.compile(
    r"\b(producer|supervising|executive|animation|inc\.?|corporation|television|"
    r"networks|llc|ltd\.?|kyung shin|title art|storyboard|casting|post production)\b",
    re.IGNORECASE,
)
# Consecutive frames count as the same cue when their text is this similar.
RUN_SIMILARITY = 0.85
# Stray digits and Latin letters Vision mixes into a Chinese subtitle line.
ZH_NOISE_RE = re.compile(
    r'[^\u4e00-\u9fff\u3400-\u4dbf\u3001\u3002\uff0c\uff01\uff1f\uff1a\uff1b\u2026\u201c\u201d\u2018\u2019\uff08\uff09\u2014\-~\u00b7]'
)


def run(cmd: list[str], **kw) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True, **kw)


def ensure_ocr_bin() -> Path:
    if OCR_BIN.exists():
        return OCR_BIN
    OCR_BIN.parent.mkdir(parents=True, exist_ok=True)
    res = run(["swiftc", "-O", str(OCR_SRC), "-o", str(OCR_BIN)])
    if res.returncode != 0:
        sys.exit(f"cannot build {OCR_BIN}: {res.stderr[-800:]}")
    return OCR_BIN


def ffprobe_duration(path: Path) -> float:
    out = run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
               "-of", "default=nw=1:nk=1", str(path)]).stdout.strip()
    return float(out)


# ------------------------------------------------------------- band frames ----

def extract_bands(video: Path, workdir: Path, fps: float, start: float, end: float) -> list[Path]:
    """One decode pass -> PNG per sampled frame, named band_%05d.png (0-based)."""
    workdir.mkdir(parents=True, exist_ok=True)
    vf = f"crop={BAND_W}:{BAND_H}:{BAND_X}:{BAND_Y},fps={fps}"
    res = run([
        "ffmpeg", "-v", "error", "-y",
        "-ss", f"{start}", "-to", f"{end}", "-i", str(video),
        "-vf", vf, "-compression_level", "1", str(workdir / "band_%05d.png"),
    ])
    if res.returncode != 0:
        sys.exit(f"ffmpeg band pass failed: {res.stderr[-500:]}")
    files = sorted(workdir.glob("band_*.png"))
    return [start + i / fps for i in range(len(files))], files


def row_crop(src: Path, dst: Path, box: tuple[int, int, int, int], scale: int,
             mode: str = "raw") -> Path:
    dst.parent.mkdir(parents=True, exist_ok=True)
    im = Image.open(src).crop(box)
    if scale != 1:
        im = im.resize((im.width * scale, im.height * scale), Image.LANCZOS)
    if mode == "gray":
        im = ImageOps.autocontrast(im.convert("L"))
    im.save(dst)
    return dst


def row_crops(frames: list[Path], outdir: Path, tag: str, box, variants) -> list[list[Path]]:
    """One list of crops (per variant) per frame."""
    return [
        [row_crop(src, outdir / f"{tag}{scale}{mode}_{src.name}", box, scale, mode)
         for (scale, mode) in variants]
        for src in frames
    ]


# ------------------------------------------------------------------- OCR ----

@dataclass
class Line:
    y: float
    x: float
    conf: float
    text: str


def _ocr_batch(paths: list[Path], langs: str, min_conf: float):
    if not paths:
        return {}, []
    manifest = tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False)
    try:
        manifest.write("\n".join(str(p) for p in paths))
        manifest.close()
        # Vision wedges a worker now and then (0% CPU, forever). A batch costs at
        # most its timeout, and the caller re-queues whatever the kill swallowed.
        timeout = max(1, OCR_TIMEOUT_BASE + OCR_TIMEOUT_PER_IMG * len(paths))
        try:
            res = run([str(ensure_ocr_bin()), "--langs", langs, "--min-conf", str(min_conf),
                       "-"], stdin=open(manifest.name), timeout=timeout)
        except subprocess.TimeoutExpired:
            print(f"  ! OCR batch ({langs}, {len(paths)} imgs) deadlocked past "
                  f"{timeout:.0f}s, retrying it", file=sys.stderr)
            return {}, list(paths)
        if res.returncode != 0:
            sys.exit(f"ocr_vision failed: {res.stderr[-500:]}")
    finally:
        os.unlink(manifest.name)

    got: dict[Path, list[Line]] = {p: [] for p in paths}
    failed: list[Path] = []
    for row in res.stdout.splitlines():
        parts = row.split("\t")
        if len(parts) != 5:
            continue
        key, y, x, conf, text = parts
        if key.startswith("!"):
            if conf == "-1":
                failed.append(Path(key[1:]))
            continue
        p = Path(key)
        if p in got:
            got[p].append(Line(float(y), float(x), float(conf), text.strip()))
    for lines in got.values():
        lines.sort(key=lambda l: (l.y, l.x))
    return got, failed


def _batches(paths: list[Path], cap: int) -> list[list[Path]]:
    return [paths[i:i + cap] for i in range(0, len(paths), cap)]


def _sweep(batches: list[list[Path]], langs: str, min_conf: float, workers: int):
    got: dict[Path, list[Line]] = {}
    failed: list[Path] = []
    if len(batches) == 1:
        parts = [_ocr_batch(batches[0], langs, min_conf)]
    else:
        with cf.ThreadPoolExecutor(max_workers=min(workers, len(batches))) as pool:
            parts = list(pool.map(lambda b: _ocr_batch(b, langs, min_conf), batches))
    for part, misses in parts:
        got.update(part)
        failed.extend(misses)
    return got, failed


def ocr(paths: list[Path], langs: str, min_conf: float, workers: int = 1,
        retries: int = 2) -> dict[Path, list[Line]]:
    """OCR `paths` in parallel batches. Vision fails a frame now and then, so a
    second sweep over the misses keeps whole sentences from silently vanishing.
    Retries use smaller batches: a poisoned frame then costs one batch, not the
    whole pass."""
    if not paths:
        return {}
    got, failed = _sweep(_batches(paths, OCR_BATCH), langs, min_conf, workers)

    for attempt in range(retries):
        if not failed:
            break
        print(f"  retrying {len(failed)} unread frames ({langs})", file=sys.stderr)
        cap = max(60, OCR_BATCH // (attempt + 1) ** 2)
        more, failed = _sweep(_batches(failed, cap), langs, min_conf, workers)
        got.update(more)
    if failed:
        print(f"  ! {len(failed)} frames still unread after retries", file=sys.stderr)
    return got


def merge_rows(lines: list[Line], clean, joiner: str) -> str:
    """Join the boxes Vision returns for one subtitle row.

    A row often comes back boxed more than once (the whole line plus its
    halves), so a box that another one already covers is dropped instead of
    appended -- otherwise the sentence repeats itself.
    """
    parts: list[str] = []
    for l in lines:
        t = clean(l.text)
        if not t:
            continue
        again = [p for p in parts if p == t or p in t or t in p
                 or SequenceMatcher(None, p, t).ratio() >= 0.9]
        if again:
            # the same row boxed twice: keep the fuller of the two readings
            if len(t) > max(len(p) for p in again):
                parts = [p for p in parts if p not in again] + [t]
            continue
        parts.append(t)
    return joiner.join(parts)


def join_lines(lines: list[Line]) -> str:
    """Merge a cue's wrapped lines; a stray background word is far shorter
    than the real subtitle next to it."""
    keep = [l for l in lines if len(l.text.strip()) > 1]
    if len(keep) > 1:
        widths = sorted(len(l.text) for l in keep)
        med = widths[len(widths) // 2]
        keep = [l for l in keep if len(l.text) >= max(3, med * 0.35)]
    return merge_rows(keep, lambda t: re.sub(r"\s+", " ", t).strip(), " ")


def join_cjk(lines: list[Line]) -> str:
    """Same, for the Chinese row: only CJK-bearing boxes, no spaces."""
    return merge_rows(lines, lambda t: ZH_NOISE_RE.sub("", re.sub(r"\s+", "", t)), "")


def norm(text: str) -> str:
    return re.sub(r"[\s.,!?;:\"'“”‘’()\[\]-]+", " ", text).strip().lower()


def looks_like_credit(text: str) -> bool:
    if CREDIT_RE.search(text):
        return True
    letters = [c for c in text if c.isalpha()]
    return bool(letters) and len(letters) >= 4 and all(c.isupper() for c in letters) \
        and not TERMINAL.search(text)


# ---------------------------------------------------------------- grouping ----

def similar(a: str, b: str) -> bool:
    if not a or not b:
        return False
    if a == b or a.startswith(b) or b.startswith(a):
        return True
    return SequenceMatcher(None, a, b).ratio() >= RUN_SIMILARITY


def pick_reading(votes: Counter) -> str:
    """Best reading of a cue = the one the most frame/scale samples agree with.

    Single-frame misreads (wrong apostrophe, wrong proper noun) lose to the
    majority; a tie goes to the longer text, which keeps punctuation Vision
    drops only on some scales.
    """
    if not votes:
        return ""
    return max(
        votes,
        key=lambda cand: (sum(c for o, c in votes.items() if similar(norm(cand), norm(o))),
                          votes[cand], len(cand)),
    )


def group_runs(times: list[float], readings: list[list[str]], fps: float,
               min_frames: int) -> list[dict]:
    """Collapse the per-frame transcript into one entry per displayed cue.

    `readings[i]` holds one text per OCR scale variant for frame `i`.
    """
    runs: list[dict] = []
    cur: dict | None = None

    def close():
        nonlocal cur
        if cur and cur["frames"] >= min_frames:
            cur["text"] = pick_reading(cur["votes"])
            runs.append(cur)
        cur = None

    for t, frame_reads in zip(times, readings):
        variants = [r for r in frame_reads if norm(r)]
        n = norm(pick_reading(Counter(variants))) if variants else ""
        if cur is not None:
            if not n:
                close()
                continue
            if similar(n, cur["norm"]):
                cur["frames"] += 1
                cur["end"] = t + 1 / fps
                cur["votes"].update(variants)
                continue
            close()
        if not n:
            continue
        cur = {"norm": n, "text": variants[0], "start": t, "end": t + 1 / fps,
               "frames": 1, "votes": Counter(variants)}
    close()
    return runs


# --------------------------------------------------------------- sentences ----

def dedupe(cues: list[dict]) -> list[dict]:
    """Collapse back-to-back near-duplicates: fansubs reveal a long line in
    pieces, and the same line can OCR two ways."""
    out: list[dict] = []
    for cue in cues:
        if out:
            prev = out[-1]
            a, b = norm(prev["en"]), norm(cue["en"])
            if similar(a, b):
                prev["end"] = max(prev["end"], cue["end"])
                if len(b) > len(a):
                    prev["en"] = cue["en"]
                if len(cue["zh"]) > len(prev["zh"]):
                    prev["zh"] = cue["zh"]
                continue
        out.append(dict(cue))
    return out


def assemble(cues: list[dict], max_gap: float, max_seconds: float, max_words: int) -> list[dict]:
    """Glue cue fragments back into whole sentences on terminal punctuation."""
    out: list[dict] = []
    for cue in cues:
        if out:
            prev = out[-1]
            gap = cue["start"] - prev["end"]
            dur = cue["end"] - prev["start"]
            words = len(prev["en"].split()) + len(cue["en"].split())
            if (gap <= max_gap and dur <= max_seconds and words <= max_words
                    and not TERMINAL.search(prev["en"]) and not DASH_START.match(cue["en"])
                    and len(prev["en"]) < 180):
                prev["end"] = cue["end"]
                prev["en"] = (prev["en"] + " " + cue["en"]).strip()
                prev["zh"] = (prev["zh"] + cue["zh"]).strip()
                continue
        out.append(dict(cue))
    return out


# ------------------------------------------------------------------ driver ----

def transcribe(video: Path, args: argparse.Namespace, work: Path) -> list[dict]:
    """Sample -> OCR every frame -> group into cues."""
    start = args.start
    end = args.end if args.end is not None else ffprobe_duration(video)
    times, bands = extract_bands(video, work / "bands", args.fps, start, end)
    print(f"{video.name}: {len(bands)} frames over {end - start:.0f}s", file=sys.stderr)

    en_groups = row_crops(bands, work / "rows", "en", EN_ROW, EN_VARIANTS[:args.variants])
    en_raw = ocr([c for g in en_groups for c in g], "en-US", args.min_conf,
                 workers=args.workers)
    readings = [[join_lines([l for l in en_raw.get(c, []) if l.y >= EN_MIN_Y])
                 for c in g] for g in en_groups]

    runs = group_runs(times, readings, args.fps, args.min_frames)
    print(f"  {len(runs)} subtitle cues", file=sys.stderr)
    if not runs:
        return runs

    def frame_at(t: float) -> Path:
        idx = max(0, min(len(bands) - 1, int(round((t - start) * args.fps))))
        return bands[idx]

    # Chinese: Vision is far less sure about CJK, so one crop often reads a
    # line wrong. Sample two frames of the cue in both boxes and let the
    # majority decide, the way the English pass does.
    samples = [frame_at(r["start"] + (r["end"] - r["start"]) * frac)
               for r in runs for frac in (0.3, 0.7)]
    zh_a = [g[0] for g in row_crops(samples, work / "rows", "zh", ZH_ROW, ((ZH_SCALE, "raw"),))]
    zh_b = [g[0] for g in row_crops(samples, work / "rows", "zha", ZH_FALLBACK_ROW,
                                    ((ZH_FALLBACK_SCALE, "raw"),))]
    zh_raw = ocr(zh_a + zh_b, "zh-Hans", args.zh_min_conf, workers=args.workers)

    def cjk(crop: Path) -> str:
        return join_cjk(zh_raw.get(crop, []))

    for i, r in enumerate(runs):
        votes = Counter(t for t in (cjk(zh_a[2 * i]), cjk(zh_a[2 * i + 1]),
                                    cjk(zh_b[2 * i]), cjk(zh_b[2 * i + 1])) if t)
        r["zh"] = pick_reading(votes)
    return runs


# Vision drops the apostrophe on some scales. Repair only the fused spellings
# that are not English words on their own, so "well" and "its" stay untouched.
FUSED = {
    "im": "I'm", "ive": "I've",
    "youre": "you're", "youve": "you've", "youll": "you'll", "youd": "you'd",
    "theyre": "they're", "theyve": "they've", "theyll": "they'll", "theyd": "they'd",
    "weve": "we've", "hes": "he's", "shes": "she's", "yall": "y'all",
    "dont": "don't", "doesnt": "doesn't", "didnt": "didn't", "cant": "can't",
    "wont": "won't", "isnt": "isn't", "arent": "aren't", "wasnt": "wasn't",
    "werent": "weren't", "couldnt": "couldn't", "wouldnt": "wouldn't",
    "shouldnt": "shouldn't", "havent": "haven't", "hasnt": "hasn't", "hadnt": "hadn't",
    "thats": "that's", "whats": "what's", "whos": "who's", "wheres": "where's",
    "heres": "here's", "theres": "there's",
}
FUSED_RE = re.compile(r"\b(" + "|".join(FUSED) + r")\b", re.IGNORECASE)
# ...and sometimes reads the apostrophe as a space instead: "they re fine".
SPLIT_APOS_RE = re.compile(
    r"\b(I|you|he|she|it|we|they|there|here|that|what|who|how|let)\s+(m|re|ve|ll|d|s)\b",
    re.IGNORECASE,
)
# Stray digits and Latin letters Vision mixes into a Chinese subtitle line.
ZH_NOISE_RE = re.compile(
    r"[^一-鿿㐀-䶿、。，！？：；…“”‘’（）—\-~·]"
)

# Scene text inside the band (a counter, a plate) is read as confidently as
# dialogue. Its signature is a leading zero or a digit-then-letter tail, and it
# is always whitespace-separated -- so a spoken "911" or "100,000" survives.
_NUMJUNK = r"(?:0\d{2,}[A-Za-z]{0,2}|\d{2,}[A-Za-z]{1,2})"
NUMERIC_JUNK_RE = re.compile(rf"^\s*{_NUMJUNK}\s*[.?!]?\s*$")
EDGE_NUM_RE = re.compile(rf"^\s*{_NUMJUNK}\s+|\s{_NUMJUNK}\s*$")


def strip_scene_numbers(text: str) -> str:
    """Cut the scene-number bleed off either end of a cue
    ("0000e Is everything all right with you, Tina? 00000")."""
    for _ in range(2):
        text = EDGE_NUM_RE.sub(" ", text, count=1)
    text = re.sub(r"\s+", " ", text).strip()
    return re.sub(r"^[\s,.;:!?]+", "", text)


def clean_en(text: str) -> str:
    text = re.sub(r"\s+", " ", text).strip()
    text = FUSED_RE.sub(lambda m: FUSED[m.group(1).lower()], text)
    text = SPLIT_APOS_RE.sub(lambda m: f"{m.group(1)}'{m.group(2)}", text)
    text = re.sub(r"\bi\b", "I", text)
    return re.sub(r"(^|(?<=[.!?]) )([a-z])", lambda m: m.group(1) + m.group(2).upper(), text)


def build_sentences(runs: list[dict], args: argparse.Namespace) -> list[dict]:
    cues = []
    for r in runs:
        text = r["text"]
        if len(text) < 2 or NUMERIC_JUNK_RE.match(text) or QUOTE_ONLY.match(text) or looks_like_credit(text):
            continue
        text = strip_scene_numbers(text)
        if len(text) < 2:
            continue
        cues.append({
            "start": r["start"], "end": r["end"],
            "en": clean_en(text),
            "zh": r.get("zh", ""),
        })
    return assemble(dedupe(cues), args.max_gap, args.max_seconds, args.max_words)


def extract(video: Path, out_path: Path, args: argparse.Namespace, work: Path) -> dict:
    duration = ffprobe_duration(video)
    runs = transcribe(video, args, work)
    sentences = build_sentences(runs, args)
    rows = [{
        "num": i,
        "start_ms": int(round(c["start"] * 1000)),
        "end_ms": int(round(c["end"] * 1000)),
        "text_en": c["en"],
        "text_zh": c["zh"],
    } for i, c in enumerate(sentences, 1)]
    payload = {
        "video": video.name,
        "duration_ms": int(duration * 1000),
        "source": "hardsub-ocr/vision",
        "sentences": rows,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
    if rows:
        durs = sorted((r["end_ms"] - r["start_ms"]) / 1000 for r in rows)
        words = sorted(len(r["text_en"].split()) for r in rows)
        print(
            f"  -> {len(rows)} sentences | dur avg {sum(durs) / len(durs):.1f}s"
            f" p90 {durs[int(len(durs) * 0.9)]:.1f}s max {durs[-1]:.1f}s"
            f" | words avg {sum(words) / len(words):.1f} max {words[-1]}"
            f" | zh missing {sum(1 for r in rows if not r['text_zh'])}",
            file=sys.stderr,
        )
    return payload


def main() -> None:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="mode", required=True)

    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("video", type=Path)
    common.add_argument("--fps", type=float, default=2.0)
    common.add_argument("--start", type=float, default=0.0, help="skip the opening (theme song)")
    common.add_argument("--end", type=float, default=None, help="stop before the credits")
    common.add_argument("--workers", type=int, default=3)
    common.add_argument("--variants", type=int, default=len(EN_VARIANTS),
                        help="English OCR scale variants per frame (1 is fastest, 3 most accurate)")
    common.add_argument("--min-conf", type=float, default=0.4)
    # Vision is bimodal on CJK: a 0.3 line is usually a misread, and wrong
    # Chinese is worse than no Chinese for a learner, so the gate is higher.
    common.add_argument("--zh-min-conf", type=float, default=0.5)

    p = sub.add_parser("extract", parents=[common])
    p.add_argument("-o", "--out", type=Path, required=True)
    p.add_argument("--min-frames", type=int, default=2)
    p.add_argument("--max-gap", type=float, default=0.4, help="glue cue fragments with a smaller gap")
    p.add_argument("--max-seconds", type=float, default=8.0)
    p.add_argument("--max-words", type=float, default=14)

    p = sub.add_parser("runs", parents=[common])
    p.add_argument("--min-frames", type=int, default=1)
    p.add_argument("--max-gap", type=float, default=0.4)
    p.add_argument("--max-seconds", type=float, default=8.0)
    p.add_argument("--max-words", type=float, default=14)

    p = sub.add_parser("probe", parents=[common])
    p.add_argument("times", help="comma separated seconds")

    args = ap.parse_args()
    ensure_ocr_bin()

    if args.mode == "probe":
        work = Path(tempfile.mkdtemp(prefix="hardsub-probe-"))
        times = [float(t) for t in args.times.split(",")]
        files = []
        for t in times:
            name = work / f"p_{t:.2f}.png"
            run(["ffmpeg", "-v", "error", "-ss", str(t), "-i", str(args.video),
                 "-vf", f"crop={BAND_W}:{BAND_H}:{BAND_X}:{BAND_Y}", "-frames:v", "1",
                 "-y", str(name)])
            files.append(name)
        en_groups = row_crops(files, work / "rows", "en", EN_ROW, EN_VARIANTS)
        zh_groups = row_crops(files, work / "rows", "zh", ZH_ROW, ((ZH_SCALE, "raw"),))
        zh_boxes = row_crops(files, work / "rows", "zha", ZH_FALLBACK_ROW,
                             ((ZH_FALLBACK_SCALE, "raw"),))
        en = ocr([c for g in en_groups for c in g], "en-US", 0.0, workers=args.workers)
        zh = ocr([c for g in zh_groups + zh_boxes for c in g], "zh-Hans", 0.0,
                 workers=args.workers)
        zh_pairs = list(zip([g[0] for g in zh_groups], [g[0] for g in zh_boxes]))
        for t, ecrops, zcrops in zip(times, en_groups, zh_pairs):
            print(f"--- t={t:.2f}")
            for crop in ecrops:
                keep = [l for l in en[crop] if not CJK.search(l.text)]
                print(f"    en {crop.name.split('_')[0]:>7}  {join_lines(keep)!r}")
            for crop in zcrops:
                print(f"    zh {crop.name.split('_')[0]:>7}  {join_cjk(zh[crop])!r}")
        shutil.rmtree(work, ignore_errors=True)
        return

    work = Path(tempfile.mkdtemp(prefix="hardsub-"))
    try:
        if args.mode == "runs":
            runs = transcribe(args.video, args, work)
            for r in build_sentences(runs, args):
                print(f"{r['start']:8.2f} {r['end']:8.2f} {r['end'] - r['start']:5.2f}  "
                      f"{r['en']!r} | {r['zh']}")
            return
        extract(args.video, args.out, args, work)
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
