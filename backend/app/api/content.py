from pathlib import Path
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse
from sqlalchemy import func
from sqlalchemy.orm import Session, selectinload

from ..db import get_db
from ..models import (
    Course,
    Lesson,
    Level,
    Media,
    Sentence,
    User,
    UserLessonProgress,
    UserSentenceProgress,
)
from ..schemas import (
    CourseBrief,
    CourseOut,
    LessonBrief,
    LessonDetail,
    MediaOut,
    SentenceOut,
    SentencePatch,
    SentenceProgressOut,
    LevelOut,
)
from ..security import get_current_user
from ..services.frame import ensure_frame, source_for_media

router = APIRouter(tags=["content"])


def media_url(m: Media) -> str:
    return "/media/" + quote(m.source_path)


def _media_out(m: Media) -> MediaOut:
    out = MediaOut.model_validate(m)
    out.url = media_url(m)
    if m.playback_path:
        out.playback_url = "/playback/" + quote(m.playback_path)
    return out


def _passed_by_lesson(db: Session, user: User, lesson_ids: list[int]) -> dict[int, int]:
    """Pass counts share one definition everywhere the UI shows progress."""
    if not lesson_ids:
        return {}
    rows = (
        db.query(Sentence.lesson_id, func.count(UserSentenceProgress.id))
        .join(UserSentenceProgress, UserSentenceProgress.sentence_id == Sentence.id)
        .filter(
            UserSentenceProgress.user_id == user.id,
            Sentence.lesson_id.in_(lesson_ids),
            UserSentenceProgress.passed_at.isnot(None),
        )
        .group_by(Sentence.lesson_id)
        .all()
    )
    return {lesson_id: int(n) for lesson_id, n in rows}


def _progress_map(db: Session, user: User, lesson_ids: list[int]) -> dict[int, UserLessonProgress]:
    rows = (
        db.query(UserLessonProgress)
        .filter(UserLessonProgress.user_id == user.id, UserLessonProgress.lesson_id.in_(lesson_ids))
        .all()
    )
    return {r.lesson_id: r for r in rows}


def _cover_lesson(db: Session, lesson_ids: list[int]) -> int | None:
    """封面取本课群里最靠前的一条有视频的课时（路径页缩略图与今日页共用）。"""
    if not lesson_ids:
        return None
    return (
        db.query(Lesson.id)
        .join(Media, Media.lesson_id == Lesson.id)
        .filter(Lesson.id.in_(lesson_ids), Media.kind == "video")
        .order_by(Lesson.order)
        .limit(1)
        .scalar()
    )


def _course_duration(db: Session, lesson_ids: list[int]) -> int:
    """每课只取它最长的一条媒体相加：音画配对时两条时长相同，直接 sum 会翻倍。"""
    if not lesson_ids:
        return 0
    rows = (
        db.query(Media.lesson_id, func.max(Media.duration_ms))
        .filter(Media.lesson_id.in_(lesson_ids))
        .group_by(Media.lesson_id)
        .all()
    )
    return sum(int(v or 0) for _, v in rows)


@router.get("/levels", response_model=list[LevelOut])
def list_levels(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    levels = db.query(Level).options(selectinload(Level.courses)).order_by(Level.order).all()
    out = []
    for lv in levels:
        lv_out = LevelOut.model_validate(lv)
        lv_out.courses = []
        for c in lv.courses:
            lesson_ids = [l.id for l in c.lessons]
            pmap = _progress_map(db, user, lesson_ids) if lesson_ids else {}
            completed = sum(1 for p in pmap.values() if p.state == "completed")
            sentence_count = (
                db.query(func.count(Sentence.id)).filter(Sentence.lesson_id.in_(lesson_ids)).scalar()
                or 0
            ) if lesson_ids else 0
            passed_count = sum(_passed_by_lesson(db, user, lesson_ids).values())
            lv_out.courses.append(
                CourseBrief(
                    id=c.id, title=c.title, description=c.description, order=c.order,
                    lesson_count=len(lesson_ids), completed_count=completed,
                    sentence_count=sentence_count, passed_count=passed_count,
                    cover_lesson_id=_cover_lesson(db, lesson_ids),
                    duration_ms=_course_duration(db, lesson_ids),
                )
            )
        out.append(lv_out)
    return out


@router.get("/courses/{course_id}", response_model=CourseOut)
def get_course(course_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    course = (
        db.query(Course)
        .options(selectinload(Course.lessons).selectinload(Lesson.media), selectinload(Course.level))
        .filter(Course.id == course_id)
        .one_or_none()
    )
    if course is None:
        raise HTTPException(404, "Course not found")
    pmap = _progress_map(db, user, [l.id for l in course.lessons])
    sentence_counts = dict(
        db.query(Sentence.lesson_id, func.count(Sentence.id))
        .filter(Sentence.lesson_id.in_([l.id for l in course.lessons]))
        .group_by(Sentence.lesson_id)
        .all()
    )
    lessons = []
    passed_map = _passed_by_lesson(db, user, [l.id for l in course.lessons])
    for l in course.lessons:
        p = pmap.get(l.id)
        # primary = subtitled video if present, else first video, else first audio
        videos = [m for m in l.media if m.kind == "video"]
        primary = next((m for m in videos if m.subtitle_format), videos[0] if videos else None)
        if primary is None and l.media:
            primary = l.media[0]
        lessons.append(
            LessonBrief(
                id=l.id, title=l.title, order=l.order,
                sentence_count=sentence_counts.get(l.id, 0),
                passed_count=passed_map.get(l.id, 0),
                state=p.state if p else "new",
                last_position_ms=p.last_position_ms if p else 0,
                primary_media=_media_out(primary) if primary else None,
            )
        )
    return CourseOut(
        id=course.id, title=course.title, description=course.description,
        level_id=course.level_id, level_name=course.level.name if course.level else "",
        lessons=lessons,
    )


@router.get("/lessons/{lesson_id}/cover")
def lesson_cover(
    lesson_id: int,
    pos_ms: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """封面帧：学习者优先用他上次停下的位置，没看过就取片长 1/4 处。"""
    lesson = (
        db.query(Lesson)
        .options(selectinload(Lesson.media))
        .filter(Lesson.id == lesson_id)
        .one_or_none()
    )
    if lesson is None:
        raise HTTPException(404, "Lesson not found")
    videos = [m for m in lesson.media if m.kind == "video"]
    primary = next((m for m in videos if m.subtitle_format), videos[0] if videos else None)
    if primary is None:
        raise HTTPException(404, "该课时没有可取帧的视频")
    last_sec = max(0, int(primary.duration_ms // 1000) - 1)
    at = pos_ms // 1000 if pos_ms > 0 else int(primary.duration_ms * 0.25 // 1000)
    at = max(0, min(at, last_sec))
    jpg = ensure_frame("lesson", lesson_id, primary, source_for_media(primary), at)
    if jpg is None:
        raise HTTPException(404, "封面帧生成失败")
    return FileResponse(jpg, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=86400"})


@router.get("/lessons/{lesson_id}", response_model=LessonDetail)
def get_lesson(lesson_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    lesson = (
        db.query(Lesson)
        .options(
            selectinload(Lesson.media),
            selectinload(Lesson.course).selectinload(Course.level),
            selectinload(Lesson.sentences),
        )
        .filter(Lesson.id == lesson_id)
        .one_or_none()
    )
    if lesson is None:
        raise HTTPException(404, "Lesson not found")

    sp_rows = (
        db.query(UserSentenceProgress)
        .filter(
            UserSentenceProgress.user_id == user.id,
            UserSentenceProgress.sentence_id.in_([s.id for s in lesson.sentences] or [0]),
        )
        .all()
    )
    p = db.query(UserLessonProgress).filter_by(user_id=user.id, lesson_id=lesson.id).one_or_none()

    siblings = (
        db.query(Lesson).filter_by(course_id=lesson.course_id).order_by(Lesson.order).all()
    )
    idx = next((i for i, l in enumerate(siblings) if l.id == lesson.id), 0)
    prev_id = siblings[idx - 1].id if idx > 0 else None
    next_id = siblings[idx + 1].id if idx < len(siblings) - 1 else None

    return LessonDetail(
        id=lesson.id,
        title=lesson.title,
        course_id=lesson.course_id,
        course_title=lesson.course.title,
        level_name=lesson.course.level.name if lesson.course.level else "",
        media=[_media_out(m) for m in lesson.media],
        sentences=[SentenceOut.model_validate(s) for s in lesson.sentences],
        state=p.state if p else "new",
        last_position_ms=p.last_position_ms if p else 0,
        sentence_progress=[
            SentenceProgressOut(
                sentence_id=r.sentence_id, listen_count=r.listen_count, repeat_count=r.repeat_count,
                shadow_count=r.shadow_count, dictation_count=r.dictation_count,
                dictation_score=r.dictation_score, shadow_score=r.shadow_score,
                passed=r.passed_at is not None, mastery=r.mastery,
            )
            for r in sp_rows
        ],
        prev_lesson_id=prev_id,
        next_lesson_id=next_id,
    )


@router.get("/sentences/{sentence_id}", response_model=SentenceOut)
def get_sentence(sentence_id: int, db: Session = Depends(get_db), _: User = Depends(get_current_user)):
    s = db.get(Sentence, sentence_id)
    if s is None:
        raise HTTPException(404, "Sentence not found")
    return SentenceOut.model_validate(s)


@router.get("/sentences/{sentence_id}/reference")
def sentence_reference(
    sentence_id: int, db: Session = Depends(get_db), _: User = Depends(get_current_user)
):
    from ..config import get_settings
    from ..services.playback import playback_file
    from ..services.reference import ensure_reference_wav

    s = db.get(Sentence, sentence_id)
    if s is None:
        raise HTTPException(404, "Sentence not found")
    media = db.get(Media, s.segment.media_id) if s.segment else None
    src: Path | None = None
    if media is not None:
        root = Path(get_settings().media_source)
        src = playback_file(media) if media.playback_path else root / media.source_path
        if not src.exists():
            src = root / media.source_path
    wav = ensure_reference_wav(s, media, src)
    if wav is None:
        raise HTTPException(404, "Reference audio unavailable")
    return FileResponse(wav, media_type="audio/wav")


@router.patch("/sentences/{sentence_id}", response_model=SentenceOut)
def edit_sentence(
    sentence_id: int, body: SentencePatch, db: Session = Depends(get_db), _: User = Depends(get_current_user)
):
    s = db.get(Sentence, sentence_id)
    if s is None:
        raise HTTPException(404, "Sentence not found")
    if body.text_en is not None:
        s.text_en = body.text_en
        s.source = "edited"
    if body.text_zh is not None:
        s.text_zh = body.text_zh
    db.commit()
    db.refresh(s)
    return SentenceOut.model_validate(s)
