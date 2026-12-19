"""周联赛接口（升级计划 4.1）。GET 就是结算：进来一次就把已结束的周补结算掉。"""

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import User
from ..schemas import LeagueOut
from ..security import get_current_user
from ..services.league import league_state

router = APIRouter(prefix="/league", tags=["league"])


@router.get("", response_model=LeagueOut)
def get_league(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    state = league_state(db, user)
    db.commit()
    return LeagueOut(**state)
