"""Media scanner / importer.

Walks MEDIA_SOURCE (read-only), probes files with ffprobe, imports subtitles
(script.json > embedded subrip > sidecar .srt/.vtt) and upserts
course/lesson/media/segment/sentence rows. Originals are never modified;
generated artifacts go to processed_dir.

Directory convention (README "添加新素材"):
    media-source/Level 05 - 慢速英语/<Course>/<媒体> + 同名 .srt | script.json
A `Level NN`/`NN` top directory picks the level; anything else lands in
Level 09 (真实影视), as before. Inside a course each file is its own lesson,
except files sharing a `partNN` marker, which merge into one lesson. `SxxEyy`
episode names title their lesson and order it season-major. Standalone
.srt/.vtt files are inputs, never lessons of their own.
"""

import json
import logging
import re
import subprocess
import threading
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import func
from sqlalchemy.orm import Session

from ..config import get_settings
from ..models import Course, Lesson, Level, Media, Segment, Sentence
from .playback import ensure_playback
from .srt import Cue, parse_srt

logger = logging.getLogger("importer")

VIDEO_EXTS = {".mkv", ".mp4", ".m4v", ".webm", ".mov", ".avi"}
AUDIO_EXTS = {".mp3", ".m4a", ".aac", ".opus", ".ogg", ".wav", ".flac"}
SUB_EXTS = {".srt", ".vtt"}
SCRIPT_NAME = "script.json"

MOVIE_TITLE = "The Pursuit of Happyness (当幸福来敲门)"
MOVIE_LEVEL = 9
DEFAULT_LEVEL = MOVIE_LEVEL

_PART_RE = re.compile(r"part\s*0*(\d+)", re.IGNORECASE)
# TV naming: S01E02 / s1e2 / S01.E02. Order keeps seasons monotonic in one course.
_EP_RE = re.compile(r"S(\d{1,2})[\s._-]*E(?:P)?[\s._-]*(\d{1,3})", re.IGNORECASE)
_NUM_PREFIX_RE = re.compile(r"^0*(\d{1,3})[\s._-]+")
_LEVEL_DIR_RE = re.compile(r"^(?:level|lv)[\s._-]*0*(\d{1,2})(?![\d])", re.IGNORECASE)
_LEVEL_PLAIN_RE = re.compile(r"^0*(\d{1,2})$")

_CJK_CHAR = "\u3400-\u4dbf\u4e00-\u9fff"
_CJK_PUNCT = "\u3000-\u303f\uff00-\uffef"
_CJK_ALL = f"{_CJK_CHAR}{_CJK_PUNCT}"
_HAS_CJK = re.compile(f"[{_CJK_CHAR}]")
_CJK_RUN_RE = re.compile(f"[{_CJK_ALL}]+")

# filename tokens that carry no lesson/course meaning when matching a sidecar subtitle
_NOISE_RE = re.compile(
    r"^(1080p|720p|480p|2160p|x26[45]|h26[45]|hevc|blu-?ray|bd-?rip|web-?(dl|rip)"
    r"|dvd-?rip|aac|mp3|subbed|chs|cht|eng|en|zh|cn|dual|remux|proper|reed|multi)$",
    re.IGNORECASE,
)

# Legacy cut superseded by the verified script dataset (app/rebuild_script.py).
SKIP_DIR_MARKERS = ("无字幕",)


def ffprobe(path: Path) -> dict:
    out = subprocess.run(
        [
            "ffprobe", "-v", "error",
            "-print_format", "json",
            "-show_format", "-show_streams",
            str(path),
        ],
        capture_output=True, text=True, timeout=120,
    )
    if out.returncode != 0:
        raise RuntimeError(f"ffprobe failed for {path}: {out.stderr[:200]}")
    return json.loads(out.stdout)


def extract_subtitle(path: Path, stream_index: int, out_path: Path) -> bool:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    res = subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y",
            "-i", str(path),
            "-map", f"0:{stream_index}",
            "-f", "srt", str(out_path),
        ],
        capture_output=True, text=True, timeout=300,
    )
    return res.returncode == 0


# ---------------------------------------------------------------- layout ----

def _clean_title(raw: str) -> str:
    """Drop a leading '01 - ' sort prefix and trailing separators."""
    stripped = _NUM_PREFIX_RE.sub("", raw).strip(" -_·.")
    return stripped or raw


@dataclass
class LessonPlan:
    level_order: int
    course_title: str
    title: str
    explicit_order: int | None = None
    order: int = 0
    paths: list[Path] = field(default_factory=list)


def _classify(rel: str, name: str) -> tuple[int, str, str, int | None]:
    """Return (level_order, course_title, lesson_title, explicit_order)."""
    part = _PART_RE.search(name)
    ep = _EP_RE.search(name)
    explicit: int | None = None
    if part:
        explicit = int(part.group(1))
    elif ep:
        explicit = int(ep.group(1)) * 100 + int(ep.group(2))
    if explicit is None:
        num = _NUM_PREFIX_RE.match(Path(name).stem)
        if num:
            explicit = int(num.group(1))

    # The bundled film keeps its historic names so a rescan can't fork its lessons.
    if "Pursuit" in name or "当幸福来敲门" in name:
        if not part:
            return DEFAULT_LEVEL, MOVIE_TITLE, _clean_title(Path(name).stem), explicit
        return MOVIE_LEVEL, MOVIE_TITLE, f"Part {explicit:02d}", explicit

    dirs = list(Path(rel).parts[:-1])
    level_order = DEFAULT_LEVEL
    if dirs:
        lm = _LEVEL_DIR_RE.match(dirs[0]) or _LEVEL_PLAIN_RE.match(dirs[0])
        if lm:
            level_order = int(lm.group(1))
            dirs = dirs[1:]

    if part:
        lesson_title: str | None = f"Part {explicit:02d}"
    elif ep:
        lesson_title = f"S{int(ep.group(1)):02d}E{int(ep.group(2)):02d}"
    else:
        lesson_title = None
    if dirs:
        course_title = _clean_title(dirs[0])
        if lesson_title is None:
            lesson_title = _clean_title(dirs[-1] if len(dirs) > 1 else Path(name).stem)
    else:
        course_title = _course_from_stem(Path(name).stem)
        lesson_title = lesson_title or course_title
    return level_order, course_title, lesson_title, explicit


def _plan_layout(files: list[tuple[str, Path, str]]) -> dict[str, LessonPlan]:
    """Map each media file to a lesson plan; lesson orders are unique per course."""
    grouped: dict[tuple[int, str, str], LessonPlan] = {}
    by_rel: dict[str, LessonPlan] = {}
    for path, rel in files:
        level, course, title, explicit = _classify(rel, path.name)
        key = (level, course, title)
        plan = grouped.get(key)
        if plan is None:
            plan = LessonPlan(level, course, title, explicit)
            grouped[key] = plan
        plan.paths.append(path)
        by_rel[rel] = plan

    by_course: dict[tuple[int, str], list[LessonPlan]] = defaultdict(list)
    for plan in grouped.values():
        by_course[(plan.level_order, plan.course_title)].append(plan)
    for lessons in by_course.values():
        orders = [p.explicit_order for p in lessons]
        if all(o is not None for o in orders) and len(set(orders)) == len(orders):
            for p in lessons:
                p.order = p.explicit_order
        else:
            lessons.sort(key=lambda p: (p.explicit_order is None, p.explicit_order or 0, p.title.lower()))
            for i, p in enumerate(lessons, start=1):
                p.order = i
    return by_rel


# ------------------------------------------------------------- sentences ----

def _split_en_zh(lines: list[str]) -> tuple[str, str | None]:
    """Split a possibly bilingual cue into English text and Chinese text."""
    en_parts: list[str] = []
    zh_parts: list[str] = []
    for line in lines:
        if not _HAS_CJK.search(line):
            en_parts.append(line)
            continue
        en_parts.append(_CJK_RUN_RE.sub(" ", line))
        zh_parts.extend(run for run in _CJK_RUN_RE.findall(line) if _HAS_CJK.search(run))
    en = re.sub(r"\s+", " ", " ".join(en_parts)).strip(" \t-·—")
    zh = re.sub(r"\s+", " ", " ".join(zh_parts)).strip()
    return en, (zh or None)


def _stem_tokens(name: str) -> set[str]:
    return {t for t in re.split(r"[^a-z0-9]+", name.lower()) if t and not _NOISE_RE.match(t)}


def _pick_sidecar(media_path: Path, dir_files: list[Path]) -> Path | None:
    subs = [p for p in dir_files if p.suffix.lower() in SUB_EXTS and p != media_path]
    if not subs:
        return None
    want = _stem_tokens(media_path.stem)
    scored = []
    for p in subs:
        got = _stem_tokens(p.stem)
        union = len(want | got) or 1
        scored.append((len(want & got) / union, p))
    scored.sort(key=lambda s: (-s[0], s[1].name))
    score, best = scored[0]
    if score >= 0.34 or len(subs) == 1:
        return best
    return None


def _load_script_json(path: Path) -> list[Cue]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    rows = raw.get("sentences", raw) if isinstance(raw, dict) else raw
    if isinstance(rows, dict):
        rows = [dict(v, num=i) for i, (_, v) in enumerate(sorted(rows.items(), key=lambda kv: int(kv[0])), 1)]
    cues: list[Cue] = []
    for i, row in enumerate(rows, start=1):
        if not isinstance(row, dict):
            continue
        text = str(row.get("text_en") or row.get("text") or row.get("en") or "").strip()
        if not text:
            continue
        start = row.get("start_ms")
        if start is None:
            start = float(row.get("start") or row.get("s") or 0) * 1000
        end = row.get("end_ms")
        if end is None:
            end = float(row.get("end") or row.get("e") or 0) * 1000
        start, end = int(start), int(end)
        if end <= start:
            end = start + 2000
        zh = str(row.get("text_zh") or row.get("zh") or "").strip() or None
        cues.append(Cue(index=i, start_ms=start, end_ms=end, text=text, lines=[text], zh=zh))
    return cues


def _import_cues(db: Session, media: Media, cues: list[Cue], segment_seconds: int, source: str) -> int:
    cues = sorted((c for c in cues if c.text or c.lines), key=lambda c: c.start_ms)
    if not cues:
        return 0
    duration = max(media.duration_ms, cues[-1].end_ms + 1000)
    n_segments = max(1, -(-duration // (segment_seconds * 1000)))
    segments = []
    for i in range(n_segments):
        seg = Segment(
            media_id=media.id,
            order=i + 1,
            start_ms=i * segment_seconds * 1000,
            end_ms=min(duration, (i + 1) * segment_seconds * 1000),
            title=f"Segment {i + 1:02d}",
        )
        db.add(seg)
        segments.append(seg)
    db.flush()

    count = 0
    per_segment_order: dict[int, int] = {}
    for cue in cues:
        if cue.lines:
            text, zh = _split_en_zh(cue.lines)
            zh = zh or cue.zh
        else:
            text, zh = cue.text, cue.zh
        if not text:
            continue
        seg_idx = min(cue.start_ms // (segment_seconds * 1000), n_segments - 1)
        per_segment_order[seg_idx] = per_segment_order.get(seg_idx, 0) + 1
        db.add(
            Sentence(
                segment_id=segments[seg_idx].id,
                lesson_id=media.lesson_id,
                order=per_segment_order[seg_idx],
                start_ms=cue.start_ms,
                end_ms=cue.end_ms,
                text_en=text,
                text_zh=zh,
                source=source,
            )
        )
        count += 1
    return count


# ------------------------------------------------------------------ scan ----

def _get_or_create(db: Session, model, defaults=None, **kwargs):
    obj = db.query(model).filter_by(**kwargs).one_or_none()
    if obj is None:
        obj = model(**kwargs, **(defaults or {}))
        db.add(obj)
        db.flush()
    return obj


def _next_order(db: Session, model, **filters) -> int:
    return (db.query(func.max(model.order)).filter_by(**filters).scalar() or 0) + 1


def _probe_media(info: dict) -> dict:
    fmt = info.get("format", {})
    streams = info.get("streams", [])
    video = next((s for s in streams if s["codec_type"] == "video"), None)
    audios = [s for s in streams if s["codec_type"] == "audio"]
    subs = [s for s in streams if s["codec_type"] == "subtitle"]
    audio = audios[0] if audios else None
    return {
        "duration_ms": int(float(fmt.get("duration", 0)) * 1000),
        "size_bytes": int(fmt.get("size", 0)),
        "width": video.get("width") if video else None,
        "height": video.get("height") if video else None,
        "video_codec": video.get("codec_name") if video else None,
        "audio_codec": audio.get("codec_name") if audio else None,
        "audio_tracks": len(audios),
        "sample_rate": int(audio["sample_rate"]) if audio and audio.get("sample_rate") else None,
        "channels": audio.get("channels") if audio else None,
        "subtitle_stream": subs[0]["index"] if subs else None,
        "subtitle_codec": subs[0].get("codec_name") if subs else None,
        "language": (audio or {}).get("tags", {}).get("language"),
    }


def scan(db: Session) -> dict:
    """Idempotent scan of MEDIA_SOURCE. Returns a summary dict."""
    settings = get_settings()
    root = Path(settings.media_source)
    processed = Path(settings.processed_dir)
    if not root.is_dir():
        raise RuntimeError(f"MEDIA_SOURCE not found: {root}")

    summary = {
        "files": 0, "media_new": 0, "media_updated": 0, "skipped": 0,
        "sentences": 0, "courses": 0, "lessons": 0,
    }

    media_files: list[tuple[str, Path, str]] = []
    all_files: list[Path] = []
    for path in sorted(root.rglob("*")):
        if not path.is_file() or path.name.startswith("."):
            continue
        rel_all = str(path.relative_to(root))
        # substring, not tuple membership: the legacy dir is named 无字幕分段
        if any(marker in rel_all for marker in SKIP_DIR_MARKERS):
            continue
        ext = path.suffix.lower()
        kind = (
            "video" if ext in VIDEO_EXTS
            else "audio" if ext in AUDIO_EXTS
            else "subtitle" if ext in SUB_EXTS
            else None
        )
        if kind is None:
            continue
        all_files.append(path)
        # Standalone subtitle files are an input, not a lesson resource of their own.
        if kind != "subtitle":
            media_files.append((kind, path, str(path.relative_to(root))))

    summary["files"] = len(media_files)
    plans = _plan_layout([(p, rel) for _, p, rel in media_files])

    pending: list[tuple[Media, Path, str, dict]] = []
    for kind, path, rel in media_files:
        plan = plans[rel]
        level = _get_or_create(
            db, Level, {"name": f"Level {plan.level_order:02d}", "description": ""},
            order=plan.level_order,
        )
        course = _get_or_create(
            db, Course, {"order": _next_order(db, Course, level_id=level.id)},
            level_id=level.id, title=plan.course_title,
        )
        lesson = _get_or_create(
            db, Lesson, {"order": plan.order}, course_id=course.id, title=plan.title
        )
        if lesson.order != plan.order:
            taken = (
                db.query(Lesson)
                .filter(
                    Lesson.course_id == course.id,
                    Lesson.order == plan.order,
                    Lesson.id != lesson.id,
                )
                .first()
            )
            lesson.order = _next_order(db, Lesson, course_id=course.id) if taken else plan.order
            db.flush()

        try:
            info = ffprobe(path)
        except Exception as exc:  # noqa: BLE001
            logger.warning("ffprobe failed %s: %s", rel, exc)
            summary["skipped"] += 1
            continue
        probe = _probe_media(info)

        media = db.query(Media).filter_by(source_path=rel).one_or_none()
        if media is not None and media.size_bytes == probe["size_bytes"]:
            summary["skipped"] += 1
            pending.append((media, path, rel, probe))
            continue
        if media is None:
            media = Media(source_path=rel, lesson_id=lesson.id)
            db.add(media)
            summary["media_new"] += 1
        else:
            summary["media_updated"] += 1
        media.kind = kind
        media.lesson_id = lesson.id
        media.mime_type = (
            "video/x-matroska" if path.suffix.lower() == ".mkv"
            else "audio/mpeg" if path.suffix.lower() == ".mp3"
            else f"{kind}/{path.suffix.lstrip('.')}"
        )
        for key in ("duration_ms", "size_bytes", "width", "height", "video_codec",
                    "audio_codec", "audio_tracks", "sample_rate", "channels", "language"):
            setattr(media, key, probe[key])
        if probe["subtitle_stream"] is not None:
            media.subtitle_format = probe["subtitle_codec"]
        db.flush()
        try:
            pb = ensure_playback(media, path)
        except Exception as exc:  # noqa: BLE001
            logger.warning("remux failed %s: %s", rel, exc)
            pb = None
        if pb:
            media.playback_path = pb
        pending.append((media, path, rel, probe))

    # Pair related media (video <-> audio, same part number) so audio-only
    # playback can fall back to the subtitled video for timings.
    for media, path, rel, probe in pending:
        m = _PART_RE.search(path.name)
        if not m:
            continue
        siblings = db.query(Media).filter(Media.lesson_id == media.lesson_id, Media.id != media.id).all()
        for sib in siblings:
            if sib.kind == "subtitle":
                continue
            sm = _PART_RE.search(sib.source_path)
            if sm and sm.group(1) == m.group(1) and sib.kind != media.kind:
                if media.kind == "audio":
                    media.related_media_id = sib.id
                elif sib.related_media_id is None:
                    sib.related_media_id = media.id

    # Sentences: script.json wins over the embedded subrip, which wins over a
    # sidecar srt. One lesson gets one sentence set, attached to its primary media.
    dir_files: dict[Path, list[Path]] = defaultdict(list)
    for path in all_files:
        dir_files[path.parent].append(path)

    by_lesson: dict[int, list[tuple[Media, Path, dict]]] = defaultdict(list)
    for media, path, rel, probe in pending:
        by_lesson[media.lesson_id].append((media, path, probe))

    for lesson_id, rows in by_lesson.items():
        if db.query(Sentence).filter(Sentence.lesson_id == lesson_id).count():
            continue
        target = next(
            (
                r for r in rows
                if r[0].kind == "video"
                and r[2]["subtitle_stream"] is not None
                and r[2]["subtitle_codec"] in ("subrip", "srt")
            ),
            None,
        )
        if target is None:
            target = next((r for r in rows if r[0].kind == "video"), None) or (rows[0] if rows else None)
        if target is None:
            continue
        media, path, probe = target

        cues: list[Cue] = []
        source = "srt_import"
        note = ""
        script = path.with_suffix(".json")
        if not script.is_file():
            shared = path.parent / SCRIPT_NAME
            # a course-level script.json only describes one lesson when the dir holds a single file
            script = shared if shared.is_file() and len(plans[media.source_path].paths) == 1 else None
        if script is not None and script.is_file():
            try:
                cues = _load_script_json(script)
                source = "script_import"
                note = f"script:{script.name}"
            except Exception as exc:  # noqa: BLE001
                logger.warning("script.json failed %s: %s", script, exc)
        elif probe["subtitle_stream"] is not None and probe["subtitle_codec"] in ("subrip", "srt"):
            srt_path = processed / f"media_{media.id}.srt"
            if extract_subtitle(path, probe["subtitle_stream"], srt_path):
                cues = parse_srt(srt_path.read_text(encoding="utf-8", errors="replace"))
                note = "embedded-subrip"
            else:
                logger.warning("subtitle extraction failed for %s", path)
        else:
            sidecar = _pick_sidecar(path, dir_files[path.parent])
            if sidecar is not None:
                cues = parse_srt(sidecar.read_text(encoding="utf-8", errors="replace"))
                note = f"sidecar:{sidecar.name}"

        if cues:
            summary["sentences"] += _import_cues(db, media, cues, settings.segment_seconds, source)
            media.note = note

    summary["courses"] = db.query(Course).count()
    summary["lessons"] = db.query(Lesson).count()
    db.commit()
    return summary


# ---------------------------------------------------------- background use --

_scan_state: dict = {
    "running": False, "started_at": None, "finished_at": None, "result": None, "error": None,
}
_scan_lock = threading.Lock()


def scan_status() -> dict:
    return dict(_scan_state)


def start_background_scan() -> dict:
    """Run scan() on a worker thread: multi-GB imports outrun any HTTP timeout."""
    from ..db import SessionLocal

    with _scan_lock:
        if _scan_state["running"]:
            return {"started": False, **_scan_state}
        _scan_state.update(
            running=True, started_at=datetime.now(timezone.utc).isoformat(),
            finished_at=None, result=None, error=None,
        )

    def run() -> None:
        db = SessionLocal()
        try:
            _scan_state["result"] = scan(db)
        except Exception as exc:  # noqa: BLE001
            logger.exception("background scan failed")
            _scan_state["error"] = str(exc)
        finally:
            db.close()
            _scan_state["running"] = False
            _scan_state["finished_at"] = datetime.now(timezone.utc).isoformat()

    threading.Thread(target=run, daemon=True).start()
    return {"started": True, **_scan_state}
