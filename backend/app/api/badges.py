"""徽章墙接口（升级计划 4.2）。GET 就是同步：进来一次就把达成的徽章盖时间戳落库。"""

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import User
from ..schemas import BadgeGroupOut, BadgeOut, BadgesOut
from ..security import get_current_user
from ..services.badges import CATEGORY_LABELS, sync_badges

router = APIRouter(prefix="/badges", tags=["badges"])


@router.get("", response_model=BadgesOut)
def list_badges(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    badges, newly = sync_badges(db, user.id)
    db.commit()
    return BadgesOut(
        groups=[
            BadgeGroupOut(
                key=key,
                label=label,
                badges=[BadgeOut(**b) for b in badges if b["category"] == key],
            )
            for key, label in CATEGORY_LABELS.items()
        ],
        earned_count=sum(1 for b in badges if b["earned"]),
        total_count=len(badges),
        newly_unlocked=[BadgeOut(**b) for b in newly],
    )
