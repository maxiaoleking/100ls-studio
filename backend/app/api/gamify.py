from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import get_db
from ..models import User
from ..schemas import TodayOut, DailyTaskOut
from ..security import get_current_user
from ..services.gamify import (
    DAILY_TASKS,
    REVIEW_CLEAR_XP,
    SHADOW_XP,
    DICTATION_XP,
    redeem_freeze,
    resolve_streak,
    reviews_due,
    task_progress,
    xp_totals,
)

router = APIRouter(prefix="/gamify", tags=["gamification"])

TASK_XP = {"shadow_pass": SHADOW_XP, "dictation": DICTATION_XP, "review_clear": REVIEW_CLEAR_XP}


@router.get("/today", response_model=TodayOut)
def today(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    s = get_settings()
    streak = resolve_streak(db, user)
    progress = task_progress(db, user.id)
    xp_total, xp_today = xp_totals(db, user.id)
    tasks = [
        DailyTaskOut(
            key=key,
            label=label,
            progress=min(progress[key], target),
            target=target,
            xp=TASK_XP[key] * target,
            done=progress[key] >= target,
        )
        for key, label, target in DAILY_TASKS
    ]
    db.commit()
    return TodayOut(
        tasks=tasks,
        tasks_done=sum(1 for t in tasks if t.done),
        xp_today=xp_today,
        xp_total=xp_total,
        reviews_due=reviews_due(db, user.id),
        pass_threshold=s.pass_threshold,
        freeze_max=s.freeze_max,
        freeze_cost_xp=s.freeze_cost_xp,
        **streak,
    )


@router.post("/freeze/redeem", response_model=TodayOut)
def redeem_card(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    try:
        redeem_freeze(db, user)
    except ValueError as e:
        raise HTTPException(409, str(e)) from e
    db.commit()
    return today(db=db, user=user)
