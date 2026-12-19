from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import (
    Lesson,
    PracticeSession,
    PronunciationScore,
    Sentence,
    User,
    UserLessonProgress,
    UserSentenceProgress,
)
from ..schemas import (
    LessonProgressIn,
    SentencePracticeIn,
    SentenceSkipIn,
    ShadowScoreIn,
    ShadowScoreOut,
)
from ..security import get_current_user
from ..services.gamify import (
    DICTATION_XP,
    award_xp,
    grade_sentence_card,
    record_shadow_attempt,
)
from ..services.stats import bump_daily_stats, compute_mastery

router = APIRouter(prefix="/progress", tags=["progress"])

LISTENING_ACTIVITIES = {"listening", "reading", "review"}
SPEAKING_ACTIVITIES = {"repeat", "speaking", "dictation"}


@router.post("/lesson", status_code=204)
def update_lesson_progress(
    body: LessonProgressIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)
):
    lesson = db.get(Lesson, body.lesson_id)
    if lesson is None:
        raise HTTPException(404, "Lesson not found")
    p = db.query(UserLessonProgress).filter_by(user_id=user.id, lesson_id=body.lesson_id).one_or_none()
    if p is None:
        p = UserLessonProgress(user_id=user.id, lesson_id=body.lesson_id)
        db.add(p)
    if body.position_ms is not None:
        p.last_position_ms = body.position_ms
    if body.state is not None:
        if body.state not in ("new", "learning", "completed"):
            raise HTTPException(422, "Invalid state")
        if body.state == "completed" and p.state != "completed":
            p.completed_at = datetime.now(timezone.utc)
        if body.state != "new" and p.state != "completed":
            p.state = body.state
        elif body.state == "completed":
            p.state = "completed"
    db.commit()


@router.post("/sentence", status_code=204)
def record_sentence_practice(
    body: SentencePracticeIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)
):
    sentence = db.get(Sentence, body.sentence_id)
    if sentence is None:
        raise HTTPException(404, "Sentence not found")
    if body.activity not in LISTENING_ACTIVITIES | SPEAKING_ACTIVITIES | {"shadowing"}:
        raise HTTPException(422, "Invalid activity")

    sp = (
        db.query(UserSentenceProgress)
        .filter_by(user_id=user.id, sentence_id=body.sentence_id)
        .one_or_none()
    )
    first_touch = sp is None
    if sp is None:
        sp = UserSentenceProgress(user_id=user.id, sentence_id=body.sentence_id)
        db.add(sp)
        db.flush()

    field = {
        "listening": "listen_count",
        "repeat": "repeat_count",
        "shadowing": "shadow_count",
        "dictation": "dictation_count",
    }.get(body.activity)
    if field:
        setattr(sp, field, getattr(sp, field) + 1)
    if body.score is not None and body.activity == "dictation":
        # keep the best attempt: mastery shouldn't drop when a correction pass scores lower
        sp.dictation_score = max(sp.dictation_score or 0.0, body.score)
        if sp.dictation_count == 1:
            award_xp(db, user.id, "dictation", DICTATION_XP, ref_type="sentence", ref_id=body.sentence_id)
        if body.score < 1.0:
            # 计划 2.4：写错的句子自动进复习队列，并按比跟读更严的一档评级
            grade_sentence_card(
                db, user.id, body.sentence_id, body.score * 100, create=True, strict=True
            )
    sp.last_practiced_at = datetime.now(timezone.utc)
    sp.mastery = compute_mastery(sp)

    db.add(
        PracticeSession(
            user_id=user.id,
            activity=body.activity,
            lesson_id=body.lesson_id or sentence.lesson_id,
            sentence_id=body.sentence_id,
            duration_ms=body.duration_ms,
            score=body.score,
        )
    )

    seconds = max(body.duration_ms // 1000, 0)
    bump_daily_stats(
        db,
        user.id,
        seconds_listening=seconds if body.activity in LISTENING_ACTIVITIES else 0,
        seconds_speaking=seconds if body.activity in SPEAKING_ACTIVITIES else 0,
        seconds_shadowing=seconds if body.activity == "shadowing" else 0,
        sentences_studied=1 if first_touch else 0,
    )
    db.commit()


@router.post("/shadowing-score", response_model=ShadowScoreOut, status_code=201)
def submit_shadowing_score(
    body: ShadowScoreIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)
):
    """Persist a browser-scored shadowing attempt and apply the pass gate."""
    if db.get(Sentence, body.sentence_id) is None:
        raise HTTPException(404, "Sentence not found")
    score, _ = record_shadow_attempt(
        db,
        user,
        sentence_id=body.sentence_id,
        lesson_id=body.lesson_id,
        recording_id=body.recording_id,
        total=body.total,
        coverage=body.coverage,
        timing=body.timing,
        pause=body.pause,
        pron=body.pron,
        rate_ratio=body.rate_ratio,
        ref_duration_ms=body.ref_duration_ms,
        user_duration_ms=body.user_duration_ms,
        issues=body.issues,
        engine=body.engine,
    )
    db.commit()
    db.refresh(score)
    return ShadowScoreOut.model_validate(score)


@router.post("/skip", status_code=204)
def skip_sentence(
    body: SentenceSkipIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)
):
    """Mark a sentence as touched without passing it — the gate lets the learner move on."""
    if db.get(Sentence, body.sentence_id) is None:
        raise HTTPException(404, "Sentence not found")
    sp = (
        db.query(UserSentenceProgress)
        .filter_by(user_id=user.id, sentence_id=body.sentence_id)
        .one_or_none()
    )
    if sp is None:
        sp = UserSentenceProgress(user_id=user.id, sentence_id=body.sentence_id)
        db.add(sp)
        db.flush()
        bump_daily_stats(db, user.id, sentences_studied=1)
    sp.last_practiced_at = datetime.now(timezone.utc)
    db.commit()


@router.get("/shadowing-scores", response_model=list[ShadowScoreOut])
def recent_shadowing_scores(
    sentence_id: int | None = None,
    limit: int = 20,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    q = db.query(PronunciationScore).filter(PronunciationScore.user_id == user.id)
    if sentence_id is not None:
        q = q.filter(PronunciationScore.sentence_id == sentence_id)
    rows = q.order_by(PronunciationScore.id.desc()).limit(min(limit, 100)).all()
    return [ShadowScoreOut.model_validate(r) for r in rows]
