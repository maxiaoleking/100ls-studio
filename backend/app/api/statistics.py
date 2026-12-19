from datetime import datetime, timedelta, timezone
import json

from fastapi import APIRouter, Depends, Query
from sqlalchemy import case, func
from sqlalchemy.orm import Session, selectinload

from ..db import get_db
from ..models import (
    Course,
    LearningStatistics,
    Lesson,
    PracticeSession,
    PronunciationScore,
    ReviewItem,
    Sentence,
    User,
    UserLessonProgress,
    UserSentenceProgress,
    Vocabulary,
)
from ..schemas import (
    AbilityOut,
    AbilitiesOut,
    DailyOut,
    DictationLessonOut,
    GoalIn,
    ImprovedSentenceOut,
    DailyMissionOut,
    DailyMissionSentence,
    NorthStarGuardrails,
    NorthStarOut,
    SummaryOut,
    WeakSpotOut,
)
from ..security import get_current_user
from ..services.gamify import DAILY_TASKS, resolve_streak, task_progress, xp_totals

router = APIRouter(prefix="/statistics", tags=["statistics"])

# 语速达标的容忍带：用户浊音时长 / 原音浊音时长落在这个区间算跟得上原速
PACE_LOW = 0.85
PACE_HIGH = 1.15
# 离线评分器只能给到片段级问题（无音素级数据），弱项按问题类型聚合
ISSUE_LABELS = {
    "rush": "抢读",
    "lag": "拖拍",
    "pause": "停顿",
    "missing": "漏读",
    "pron": "发音偏差",
}


@router.get("/summary", response_model=SummaryOut)
def summary(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    uid = user.id
    agg = db.query(
        func.coalesce(func.sum(LearningStatistics.seconds_listening), 0),
        func.coalesce(func.sum(LearningStatistics.seconds_speaking), 0),
        func.coalesce(func.sum(LearningStatistics.seconds_shadowing), 0),
        func.coalesce(func.sum(LearningStatistics.sentences_studied), 0),
        func.coalesce(func.sum(LearningStatistics.recordings_count), 0),
        func.count(func.distinct(LearningStatistics.day)),
    ).filter(LearningStatistics.user_id == uid).one()

    streak = resolve_streak(db, user)
    progress = task_progress(db, uid)
    xp_total, xp_today = xp_totals(db, uid)
    tasks_done = sum(1 for key, _, target in DAILY_TASKS if progress[key] >= target)
    sentences_passed = (
        db.query(func.count(UserSentenceProgress.id))
        .filter(UserSentenceProgress.user_id == uid, UserSentenceProgress.passed_at.isnot(None))
        .scalar()
        or 0
    )

    lessons_completed = (
        db.query(func.count(UserLessonProgress.id))
        .filter_by(user_id=uid, state="completed")
        .scalar()
        or 0
    )
    lessons_total = db.query(func.count(Lesson.id)).scalar() or 0
    sentences_mastered = (
        db.query(func.count(UserSentenceProgress.id))
        .filter(UserSentenceProgress.user_id == uid, UserSentenceProgress.mastery >= 4)
        .scalar()
        or 0
    )
    shadowing_sessions = (
        db.query(func.count(PracticeSession.id))
        .filter_by(user_id=uid, activity="shadowing")
        .scalar()
        or 0
    )
    vocabulary_count = (
        db.query(func.count(Vocabulary.id)).filter(Vocabulary.owner_id == uid).scalar() or 0
    )
    dictation_count, dictation_avg = db.query(
        func.count(PracticeSession.id),
        func.coalesce(func.avg(PracticeSession.score), 0.0),
    ).filter(PracticeSession.user_id == uid, PracticeSession.activity == "dictation").one()
    now = datetime.now(timezone.utc)
    reviews_due = (
        db.query(func.count(ReviewItem.id))
        .filter(
            ReviewItem.user_id == uid,
            ReviewItem.state != "mastered",
            (ReviewItem.next_review_at.is_(None)) | (ReviewItem.next_review_at <= now),
        )
        .scalar()
        or 0
    )
    today = now.date()
    today_row = (
        db.query(LearningStatistics).filter_by(user_id=uid, day=today).one_or_none()
    )
    today_seconds = (
        today_row.seconds_listening + today_row.seconds_speaking + today_row.seconds_shadowing
        if today_row
        else 0
    )

    # current level/lesson: most recent practice session's lesson
    current_level, current_lesson = "", ""
    current_lesson_id: int | None = None
    resume_position_ms = 0
    resume_sentence_num: int | None = None
    resume_sentence_total: int | None = None
    last = (
        db.query(PracticeSession)
        .filter(PracticeSession.user_id == uid, PracticeSession.lesson_id.isnot(None))
        .order_by(PracticeSession.id.desc())
        .first()
    )
    if last is None:
        last_p = (
            db.query(UserLessonProgress)
            .filter_by(user_id=uid)
            .order_by(UserLessonProgress.updated_at.desc())
            .first()
        )
        lesson_id = last_p.lesson_id if last_p else None
    else:
        lesson_id = last.lesson_id
    if lesson_id:
        lesson = (
            db.query(Lesson)
            .options(selectinload(Lesson.course).selectinload(Course.level))
            .filter(Lesson.id == lesson_id)
            .one_or_none()
        )
        if lesson and lesson.course:
            current_lesson = f"{lesson.course.title} · {lesson.title}"
            current_level = lesson.course.level.name if lesson.course.level else ""
            current_lesson_id = lesson.id
            # 续学第 N 句：按上次播放位置落点之后的那一句，供今日页封面卡显示
            p = (
                db.query(UserLessonProgress)
                .filter_by(user_id=uid, lesson_id=lesson.id)
                .one_or_none()
            )
            resume_position_ms = p.last_position_ms if p else 0
            total = (
                db.query(func.count(Sentence.id))
                .filter(Sentence.lesson_id == lesson.id)
                .scalar()
                or 0
            )
            if total:
                before = (
                    db.query(func.count(Sentence.id))
                    .filter(Sentence.lesson_id == lesson.id, Sentence.start_ms <= resume_position_ms)
                    .scalar()
                    or 0
                )
                resume_sentence_total = int(total)
                resume_sentence_num = min(int(before) + 1, int(total))

    db.commit()  # persist any freeze card the streak resolution consumed
    return SummaryOut(
        learning_days=agg[5],
        streak_days=streak["streak_days"],
        total_seconds=agg[0] + agg[1] + agg[2],
        seconds_listening=agg[0],
        seconds_speaking=agg[1],
        seconds_shadowing=agg[2],
        lessons_completed=lessons_completed,
        lessons_total=lessons_total,
        sentences_mastered=sentences_mastered,
        sentences_studied=agg[3],
        vocabulary_count=vocabulary_count,
        dictation_sessions=dictation_count,
        dictation_avg_score=round(float(dictation_avg) * 100, 1),
        recordings_count=agg[4],
        shadowing_sessions=shadowing_sessions,
        reviews_due=reviews_due,
        current_level=current_level,
        current_lesson=current_lesson,
        current_lesson_id=current_lesson_id,
        resume_position_ms=resume_position_ms,
        resume_sentence_num=resume_sentence_num,
        resume_sentence_total=resume_sentence_total,
        today_seconds=today_seconds,
        daily_goal_minutes=user.daily_goal_minutes,
        today_goal_pct=(today_seconds / (user.daily_goal_minutes * 60)) if user.daily_goal_minutes > 0 else 0.0,
        sentences_passed=sentences_passed,
        streak_freeze_count=streak["streak_freeze_count"],
        streak_protected_day=streak["streak_protected_day"],
        streak_at_risk=streak["streak_at_risk"],
        xp_total=xp_total,
        xp_today=xp_today,
        tasks_done=tasks_done,
    )


@router.patch("/goal", response_model=SummaryOut)
def set_goal(
    body: GoalIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)
):
    goal = max(0, min(body.daily_goal_minutes, 1440))
    user.daily_goal_minutes = goal
    db.commit()
    return summary(db=db, user=user)


@router.get("/dictation-by-lesson", response_model=list[DictationLessonOut])
def dictation_by_lesson(
    db: Session = Depends(get_db), user: User = Depends(get_current_user)
):
    """每课听写正确率：一句取最好的一次，再按课平均（升级计划 2.4）。"""
    avg = func.avg(UserSentenceProgress.dictation_score)
    rows = (
        db.query(
            Sentence.lesson_id,
            Lesson.title,
            func.count(UserSentenceProgress.id),
            avg,
        )
        .join(Lesson, Lesson.id == Sentence.lesson_id)
        .join(UserSentenceProgress, UserSentenceProgress.sentence_id == Sentence.id)
        .filter(
            UserSentenceProgress.user_id == user.id,
            UserSentenceProgress.dictation_count > 0,
            UserSentenceProgress.dictation_score.isnot(None),
        )
        .group_by(Sentence.lesson_id, Lesson.title)
        .order_by(Sentence.lesson_id)
        .all()
    )
    if not rows:
        return []
    totals = dict(
        db.query(Sentence.lesson_id, func.count(Sentence.id))
        .filter(Sentence.lesson_id.in_([r[0] for r in rows]))
        .group_by(Sentence.lesson_id)
        .all()
    )
    return [
        DictationLessonOut(
            lesson_id=r[0],
            lesson_title=r[1],
            sentences_practiced=int(r[2]),
            sentences_total=int(totals.get(r[0], 0)),
            accuracy=round(float(r[3] or 0.0) * 100, 1),
        )
        for r in rows
    ]


@router.get("/abilities", response_model=AbilitiesOut)
def abilities(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """四维能力（升级计划 2.6）：发音 / 流利度 / 词汇 / 坚持，外加弱项与本周进步。

    全部来自本地离线评分落库的字段，不依赖任何云端 ASR。窗口内没有数据点的维度
    返回 score=None，由前端显示引导文案而不是 0 分。
    """
    now = datetime.now(timezone.utc)
    week_ago = now - timedelta(days=7)
    month_ago = now - timedelta(days=30)

    attempts = (
        db.query(PronunciationScore.total, PronunciationScore.rate_ratio)
        .filter(
            PronunciationScore.user_id == user.id,
            PronunciationScore.created_at >= week_ago,
        )
        .all()
    )
    n = len(attempts)
    pron_score = round(sum(a[0] for a in attempts) / n, 1) if n else None
    on_pace = sum(1 for a in attempts if PACE_LOW <= (a[1] or 0.0) <= PACE_HIGH)
    fluency_score = round(100.0 * on_pace / n, 1) if n else None

    graded_vocab, mastered_vocab = db.query(
        func.count(ReviewItem.id),
        func.coalesce(
            func.sum(case((ReviewItem.last_grade.in_(("good", "easy")), 1), else_=0)), 0
        ),
    ).filter(
        ReviewItem.user_id == user.id,
        ReviewItem.item_type == "vocabulary",
        ReviewItem.last_grade.isnot(None),
    ).one()
    vocab_score = (
        round(100.0 * int(mastered_vocab) / int(graded_vocab), 1) if graded_vocab else None
    )

    days_active = (
        db.query(func.count(func.distinct(LearningStatistics.day)))
        .filter(LearningStatistics.user_id == user.id, LearningStatistics.day >= month_ago.date())
        .scalar()
        or 0
    )
    consistency_score = round(100.0 * days_active / 30, 1) if days_active else None

    dimensions = [
        AbilityOut(
            key="pronunciation",
            label="发音",
            score=pron_score,
            sample=n,
            detail=f"近 7 天 {n} 次跟读均分",
            hint="跟读一句就有分数 · 去挑一课练口",
        ),
        AbilityOut(
            key="fluency",
            label="流利度",
            score=fluency_score,
            sample=n,
            detail=f"近 7 天 {on_pace}/{n} 次语速跟得上原音",
            hint="跟读时贴近原音语速即可统计",
        ),
        AbilityOut(
            key="vocabulary",
            label="词汇",
            score=vocab_score,
            sample=int(graded_vocab),
            detail=f"复习过的 {int(graded_vocab)} 张生词卡里 {int(mastered_vocab)} 张评级 ≥ Good",
            hint="把生词收进生词本并复习一次，这里就会出现掌握率",
        ),
        AbilityOut(
            key="consistency",
            label="坚持",
            score=consistency_score,
            sample=days_active,
            detail=f"近 30 天有 {days_active} 天学习记录",
            hint="近 30 天还没有学习记录，今天练一句就能点亮第 1 天",
        ),
    ]

    weak_spots = _weak_spots(db, user.id, month_ago)
    most_improved = _most_improved(db, user.id, week_ago)
    return AbilitiesOut(
        dimensions=dimensions, weak_spots=weak_spots, most_improved=most_improved
    )


def _weak_spots(db: Session, user_id: int, since: datetime) -> list[WeakSpotOut]:
    """近 30 天跟读批改成因 Top3。离线评分给的是片段级问题，没有音素级数据。"""
    rows = (
        db.query(
            PronunciationScore.sentence_id,
            PronunciationScore.lesson_id,
            PronunciationScore.issues_json,
        )
        .filter(
            PronunciationScore.user_id == user_id,
            PronunciationScore.created_at >= since,
            PronunciationScore.issues_json != "",
        )
        .order_by(PronunciationScore.id.desc())
        .limit(500)
        .all()
    )
    counts: dict[str, int] = {}
    example: dict[str, tuple[int, int]] = {}
    for sentence_id, lesson_id, raw in rows:
        try:
            issues = json.loads(raw)
        except (TypeError, ValueError):
            continue
        if not isinstance(issues, list):
            continue
        for issue in issues:
            kind = issue.get("kind") if isinstance(issue, dict) else None
            if kind not in ISSUE_LABELS:
                continue
            counts[kind] = counts.get(kind, 0) + 1
            if kind not in example and lesson_id is not None:
                example[kind] = (sentence_id, lesson_id)
    top = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:3]
    return [
        WeakSpotOut(
            kind=kind,
            label=ISSUE_LABELS[kind],
            count=count,
            sentence_id=example[kind][0],
            lesson_id=example[kind][1],
        )
        for kind, count in top
        if kind in example
    ]


def _most_improved(db: Session, user_id: int, since: datetime) -> ImprovedSentenceOut | None:
    """本周内「第一次 → 最新一次」提升最多的一句。"""
    rows = (
        db.query(
            PronunciationScore.sentence_id,
            PronunciationScore.lesson_id,
            PronunciationScore.total,
        )
        .filter(
            PronunciationScore.user_id == user_id,
            PronunciationScore.created_at >= since,
        )
        .order_by(PronunciationScore.sentence_id, PronunciationScore.id)
        .all()
    )
    first: dict[int, int] = {}
    last: dict[int, int] = {}
    lesson_of: dict[int, int] = {}
    seen: dict[int, int] = {}
    for sentence_id, lesson_id, total in rows:
        if lesson_id is None:
            continue
        first.setdefault(sentence_id, total)
        last[sentence_id] = total
        lesson_of[sentence_id] = lesson_id
        seen[sentence_id] = seen.get(sentence_id, 0) + 1
    candidates = [
        (sid, last[sid] - first[sid]) for sid in first if seen[sid] >= 2 and last[sid] > first[sid]
    ]
    if not candidates:
        return None
    sid, delta = max(candidates, key=lambda kv: kv[1])
    sentence = db.query(Sentence).filter(Sentence.id == sid).one_or_none()
    if sentence is None:
        return None
    return ImprovedSentenceOut(
        sentence_id=sid,
        lesson_id=lesson_of[sid],
        text_en=sentence.text_en,
        first_score=first[sid],
        last_score=last[sid],
        delta=delta,
        attempts=seen[sid],
    )


@router.get("/daily", response_model=list[DailyOut])
def daily(
    days: int = Query(30, ge=1, le=365),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    since = datetime.now(timezone.utc).date() - timedelta(days=days - 1)
    rows = (
        db.query(LearningStatistics)
        .filter(LearningStatistics.user_id == user.id, LearningStatistics.day >= since)
        .order_by(LearningStatistics.day)
        .all()
    )
    return [
        DailyOut(
            day=r.day,
            seconds_listening=r.seconds_listening,
            seconds_speaking=r.seconds_speaking,
            seconds_shadowing=r.seconds_shadowing,
            sentences_studied=r.sentences_studied,
            recordings_count=r.recordings_count,
            reviews_done=r.reviews_done,
        )
        for r in rows
    ]


def _has_sentence_output(sp: UserSentenceProgress) -> bool:
    return bool(
        (sp.shadow_count or 0) >= 1
        or sp.passed_at is not None
        or (sp.dictation_score is not None and sp.dictation_score >= 0.8)
    )


def _ensure_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


@router.get("/north-star", response_model=NorthStarOut)
def north_star(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """North Star Metric: Weekly Mastered Sentences (target 35/week) + 3 guardrails + Daily 5-sentence mission."""
    uid = user.id
    now = datetime.now(timezone.utc)
    today = now.date()
    week_start_date = today - timedelta(days=today.weekday())
    week_end_date = week_start_date + timedelta(days=6)
    week_start_dt = datetime(
        week_start_date.year, week_start_date.month, week_start_date.day, tzinfo=timezone.utc
    )
    today_start_dt = datetime(today.year, today.month, today.day, tzinfo=timezone.utc)

    # Load all sentence progress + sentence FSRS review items for this user
    sp_rows = db.query(UserSentenceProgress).filter(UserSentenceProgress.user_id == uid).all()
    ri_rows = (
        db.query(ReviewItem)
        .filter(ReviewItem.user_id == uid, ReviewItem.item_type == "sentence")
        .all()
    )
    ri_by_sid = {r.item_id: r for r in ri_rows}
    sp_by_sid = {sp.sentence_id: sp for sp in sp_rows}

    total_mastered = 0
    weekly_mastered = 0
    weekly_output_only = 0
    done_today = 0

    for sp in sp_rows:
        has_out = _has_sentence_output(sp)
        if not has_out:
            continue
        ri = ri_by_sid.get(sp.sentence_id)
        srs_ok = bool(ri is not None and (ri.review_count or 0) >= 1)
        last_p = _ensure_utc(sp.last_practiced_at)
        last_r = _ensure_utc(ri.last_reviewed_at) if ri else None

        if last_p and last_p >= today_start_dt:
            done_today += 1

        if srs_ok:
            total_mastered += 1
            closed_at = max(dt for dt in (last_p, last_r) if dt is not None) if (last_p or last_r) else None
            if closed_at and closed_at >= week_start_dt:
                weekly_mastered += 1
        else:
            if last_p and last_p >= week_start_dt:
                weekly_output_only += 1

    # Guardrail 1: speaking / shadowing distinct sentences this week
    speaking_sentences_week = (
        db.query(func.count(func.distinct(PracticeSession.sentence_id)))
        .filter(
            PracticeSession.user_id == uid,
            PracticeSession.sentence_id.isnot(None),
            PracticeSession.activity.in_(("shadowing", "speaking", "repeat")),
            PracticeSession.created_at >= week_start_dt,
        )
        .scalar()
        or 0
    )
    speaking_target_week = 12
    active_week_denom = max(weekly_mastered + weekly_output_only, 1)
    speaking_ratio = round(min(1.0, speaking_sentences_week / active_week_denom), 2) if (weekly_mastered + weekly_output_only) > 0 else 0.0

    # Guardrail 2: FSRS due today & clear rate
    srs_due_today = (
        db.query(func.count(ReviewItem.id))
        .filter(
            ReviewItem.user_id == uid,
            ReviewItem.state != "mastered",
            (ReviewItem.next_review_at.is_(None)) | (ReviewItem.next_review_at <= now),
        )
        .scalar()
        or 0
    )
    today_row = db.query(LearningStatistics).filter_by(user_id=uid, day=today).one_or_none()
    srs_done_today = int(today_row.reviews_done) if today_row else 0
    srs_total_today = srs_done_today + srs_due_today
    srs_clear_rate = round(srs_done_today / srs_total_today, 2) if srs_total_today > 0 else 1.0

    # Guardrail 3: vocabulary captured this week
    vocab_week_count = (
        db.query(func.count(Vocabulary.id))
        .filter(Vocabulary.owner_id == uid, Vocabulary.created_at >= week_start_dt)
        .scalar()
        or 0
    )

    # Daily guided mission: pick 5 sentences from most recently active unfinished lesson
    mission_lesson: Lesson | None = None
    last_ps = (
        db.query(PracticeSession)
        .filter(PracticeSession.user_id == uid, PracticeSession.lesson_id.isnot(None))
        .order_by(PracticeSession.id.desc())
        .first()
    )
    candidate_ids: list[int] = []
    if last_ps and last_ps.lesson_id:
        candidate_ids.append(last_ps.lesson_id)
    for lp in (
        db.query(UserLessonProgress)
        .filter(UserLessonProgress.user_id == uid, UserLessonProgress.state != "completed")
        .order_by(UserLessonProgress.updated_at.desc())
        .limit(5)
        .all()
    ):
        if lp.lesson_id not in candidate_ids:
            candidate_ids.append(lp.lesson_id)

    mission_sentences: list[DailyMissionSentence] = []
    for lid in candidate_ids:
        lesson = db.get(Lesson, lid)
        if not lesson:
            continue
        sents = (
            db.query(Sentence)
            .filter(Sentence.lesson_id == lid)
            .order_by(Sentence.order.asc(), Sentence.start_ms.asc())
            .all()
        )
        if not sents:
            continue
        pending = [s for s in sents if not (s.id in sp_by_sid and _has_sentence_output(sp_by_sid[s.id]))]
        chosen = pending[:5] if pending else sents[:5]
        mission_lesson = lesson
        for s in chosen:
            sp = sp_by_sid.get(s.id)
            ri = ri_by_sid.get(s.id)
            has_out = _has_sentence_output(sp) if sp else False
            in_srs = ri is not None
            mastered = bool(has_out and ri is not None and (ri.review_count or 0) >= 1)
            mission_sentences.append(
                DailyMissionSentence(
                    id=s.id,
                    order=s.order,
                    text_en=s.text_en,
                    text_zh=s.text_zh,
                    start_ms=s.start_ms,
                    end_ms=s.end_ms,
                    has_output=has_out,
                    in_srs=in_srs,
                    mastered=mastered,
                )
            )
        break

    if mission_lesson is None:
        first_lesson = db.query(Lesson).order_by(Lesson.id.asc()).first()
        if first_lesson:
            mission_lesson = first_lesson
            sents = (
                db.query(Sentence)
                .filter(Sentence.lesson_id == first_lesson.id)
                .order_by(Sentence.order.asc(), Sentence.start_ms.asc())
                .limit(5)
                .all()
            )
            for s in sents:
                mission_sentences.append(
                    DailyMissionSentence(
                        id=s.id,
                        order=s.order,
                        text_en=s.text_en,
                        text_zh=s.text_zh,
                        start_ms=s.start_ms,
                        end_ms=s.end_ms,
                    )
                )

    course_title = ""
    if mission_lesson:
        course = db.get(Course, mission_lesson.course_id)
        course_title = course.title if course else ""

    streak = resolve_streak(db, user)

    return NorthStarOut(
        weekly_target=35,
        weekly_mastered=weekly_mastered,
        weekly_output_only=weekly_output_only,
        week_start=week_start_date.isoformat(),
        week_end=week_end_date.isoformat(),
        total_mastered=total_mastered,
        six_month_target=900,
        streak_days=streak["streak_days"],
        guardrails=NorthStarGuardrails(
            speaking_sentences_week=speaking_sentences_week,
            speaking_target_week=speaking_target_week,
            speaking_ratio=speaking_ratio,
            srs_due_today=srs_due_today,
            srs_done_today=srs_done_today,
            srs_clear_rate=srs_clear_rate,
            vocab_week_count=vocab_week_count,
            vocab_target_week=15,
        ),
        daily_mission=DailyMissionOut(
            target=5,
            done_today=done_today,
            lesson_id=mission_lesson.id if mission_lesson else None,
            lesson_title=mission_lesson.title if mission_lesson else "",
            course_title=course_title,
            sentences=mission_sentences,
        ),
    )
