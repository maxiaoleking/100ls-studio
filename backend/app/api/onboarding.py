from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import User
from ..schemas import (
    OnboardingFinishIn,
    OnboardingOut,
    OnboardingSample,
    OnboardingStartOut,
)
from ..security import get_current_user
from ..services.onboarding import pick_samples, recommend, resolve

router = APIRouter(prefix="/onboarding", tags=["onboarding"])

GOALS = ("daily_conversation", "media_shadowing", "exam")
NO_CONTENT = "内容尚未导入，请先在学习资源目录放入素材"


@router.get("/start", response_model=OnboardingStartOut)
def start(
    goal: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)
):
    """三步引导第二步：给出推荐起始 Level 的 3 句跟读采样。"""
    if goal not in GOALS:
        raise HTTPException(422, "未知目标")
    picked = recommend(db, goal)
    if picked is None:
        raise HTTPException(409, NO_CONTENT)
    level, lesson = picked
    return OnboardingStartOut(
        level_id=level.id,
        level_name=level.name,
        level_order=level.order,
        lesson_id=lesson.id,
        lesson_title=lesson.title,
        samples=[
            OnboardingSample(
                sentence_id=s.id,
                lesson_id=s.lesson_id,
                text_en=s.text_en,
                start_ms=s.start_ms,
                end_ms=s.end_ms,
            )
            for s in pick_samples(db, lesson)
        ],
    )


@router.post("/finish", response_model=OnboardingOut)
def finish(
    body: OnboardingFinishIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """记录目标与完成时间；采样分只决定推荐档位，用户手动选的 Level 优先。"""
    if body.level_id is not None:
        picked = resolve(db, body.level_id)
        if picked is None:
            raise HTTPException(422, "该 Level 还没有可学内容")
    else:
        picked = recommend(db, body.goal, body.avg_score)
        if picked is None:
            raise HTTPException(409, NO_CONTENT)
    level, lesson = picked

    user.goal = body.goal
    user.onboarded_at = datetime.now(timezone.utc)
    db.commit()
    return OnboardingOut(
        goal=user.goal,
        level_id=level.id,
        level_name=level.name,
        lesson_id=lesson.id,
        lesson_title=lesson.title,
    )
