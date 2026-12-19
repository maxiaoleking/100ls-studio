"""Rebuild lesson sentences from the verified film script.

The bundled dataset (app/data/script_sentences.json) holds the 1,350 script lines
with timings warped onto the real part-video timeline
(video_time = 1.00610 * note_time - 2.00, frame-verified).

Run: python -m app.rebuild_script
"""

import json
import logging
from pathlib import Path

from sqlalchemy import update

from .db import SessionLocal
from .models import (
    Lesson,
    Media,
    PracticeSession,
    Recording,
    ReviewItem,
    Segment,
    Sentence,
    UserSentenceProgress,
)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
log = logging.getLogger("rebuild")

DATA = Path(__file__).resolve().parent / "data" / "script_sentences.json"
TARGET_PREFIX = "当幸福来敲门"
LEGACY_PREFIX = "无字幕"
SEGMENT_MS = 120_000


def _purge_sentence_dependents(db, sentence_ids: list[int]) -> None:
    if not sentence_ids:
        return
    db.query(UserSentenceProgress).filter(UserSentenceProgress.sentence_id.in_(sentence_ids)).delete(
        synchronize_session=False
    )
    db.query(ReviewItem).filter(
        ReviewItem.item_type == "sentence", ReviewItem.item_id.in_(sentence_ids)
    ).delete(synchronize_session=False)
    db.execute(
        update(Recording).where(Recording.sentence_id.in_(sentence_ids)).values(sentence_id=None)
    )
    db.execute(
        update(PracticeSession)
        .where(PracticeSession.sentence_id.in_(sentence_ids))
        .values(sentence_id=None)
    )


def rebuild_part(db, lesson: Lesson, part: int, lines: list[dict]) -> int:
    videos = [m for m in lesson.media if m.kind == "video"]
    target = next((m for m in videos if TARGET_PREFIX in m.source_path), None)
    # Legacy SUNSPOT cut differs from the target cut (up to ~8s per part), so its
    # companion audio would drift against the rebuilt timings: drop video+audio.
    legacy = [m for m in lesson.media if LEGACY_PREFIX in m.source_path]
    if target is None:
        raise SystemExit(f"lesson {lesson.id}: no {TARGET_PREFIX} video media")

    old_ids = [s.id for s in db.query(Sentence).filter(Sentence.lesson_id == lesson.id).all()]
    _purge_sentence_dependents(db, old_ids)
    db.query(Sentence).filter(Sentence.lesson_id == lesson.id).delete(synchronize_session=False)
    for m in legacy + [target]:
        db.query(Segment).filter(Segment.media_id == m.id).delete(synchronize_session=False)
    db.flush()

    for m in legacy:
        db.query(Media).filter(Media.related_media_id == m.id).update(
            {Media.related_media_id: None}, synchronize_session=False
        )
        db.delete(m)
    db.flush()

    duration = target.duration_ms or (lines[-1]["end_ms"] + 5_000)
    n_seg = max(1, -(-duration // SEGMENT_MS))
    segments = []
    for i in range(n_seg):
        seg = Segment(
            media_id=target.id,
            order=i + 1,
            start_ms=i * SEGMENT_MS,
            end_ms=min(duration, (i + 1) * SEGMENT_MS),
            title=f"Segment {i + 1:02d}",
        )
        db.add(seg)
        segments.append(seg)
    db.flush()

    per_seg: dict[int, int] = {}
    for line in lines:
        idx = min(n_seg - 1, line["start_ms"] // SEGMENT_MS)
        per_seg[idx] = per_seg.get(idx, 0) + 1
        db.add(
            Sentence(
                segment_id=segments[idx].id,
                lesson_id=lesson.id,
                order=per_seg[idx],
                start_ms=line["start_ms"],
                end_ms=line["end_ms"],
                text_en=line["text"],
                text_zh=None,
                source="script_import",
            )
        )
    db.flush()
    return len(lines)


def main() -> None:
    data = json.loads(DATA.read_text(encoding="utf-8"))
    db = SessionLocal()
    try:
        for part in range(1, 7):
            target_media = (
                db.query(Media)
                .filter(Media.kind == "video", Media.source_path.like(f"%{TARGET_PREFIX}%"))
                .order_by(Media.id)
                .all()
            )
            by_part = {m.lesson_id: m for m in target_media if m.lesson_id}
            lessons = (
                db.query(Lesson).filter(Lesson.order == part, Lesson.id.in_(list(by_part))).first()
            )
            if lessons is None:
                raise SystemExit(f"no lesson order={part} with a {TARGET_PREFIX} video")
            n = rebuild_part(db, lessons, part, data[str(part)])
            log.info("lesson %s (part %d): %d sentences rebuilt", lessons.id, part, n)
        db.commit()
        total = db.query(Sentence).count()
        log.info("total sentences now: %d", total)
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


if __name__ == "__main__":
    main()
